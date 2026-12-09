//! Typed adapters for the tools a build from Xcode runs: the project's preparation command,
//! `xcodebuild`, `codesign`, and `security`. Each runs with the caller's child environment, an
//! explicit working directory, and stdin closed, and its output is passed on as progress.

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use plist::{Dictionary, Value};

use super::project::{Container, Project};
use crate::mise::collect;
use crate::settings::find_on_path;
use crate::{Error, ErrorDetails, ErrorKind, Progress, Recovery};

/// The last lines of a failing tool's output kept in its error.
const OUTPUT_LINES: usize = 40;

/// Finds and runs tools in the caller's environment.
pub(crate) struct Tools<'a> {
    environment: &'a BTreeMap<OsString, OsString>,
}

impl<'a> Tools<'a> {
    pub(crate) fn new(environment: &'a BTreeMap<OsString, OsString>) -> Tools<'a> {
        Tools { environment }
    }

    /// `name` on the environment's `PATH`.
    pub(crate) fn find(&self, name: &str) -> Option<PathBuf> {
        let path = self.environment.get(OsStr::new("PATH"))?;
        find_on_path(OsStr::new(name), path)
    }

    pub(crate) fn xcodebuild(&self) -> Result<PathBuf, Error> {
        self.find("xcodebuild").ok_or_else(|| {
            Error::precondition(
                "xcodebuild is not on PATH; publishing from Xcode needs Xcode on a Mac",
            )
            .with_details(ErrorDetails { command: Some("xcodebuild".into()), ..Default::default() })
            .recover(Recovery::InstallXcode)
        })
    }

    /// Runs `program` in `directory`, its output reported as progress; fails with `BuildFailed`
    /// when it does.
    pub(crate) fn run(
        &self,
        program: &Path,
        arguments: &[OsString],
        directory: &Path,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<String, Error> {
        let command_line = describe(program, arguments);
        let mut child = Command::new(program)
            .args(arguments)
            .current_dir(directory)
            .env_clear()
            .envs(self.environment)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| {
                Error::new(ErrorKind::BuildFailed, format!("cannot run {command_line}: {error}"))
                    .with_details(ErrorDetails {
                        command: Some(command_line.clone()),
                        ..Default::default()
                    })
            })?;
        let collected = collect(child.stdout.take(), child.stderr.take(), progress);
        let status = child.wait().map_err(|error| {
            Error::new(ErrorKind::BuildFailed, format!("cannot wait for {command_line}: {error}"))
        })?;
        let (stdout, stderr) = collected.map_err(|error| {
            Error::new(
                ErrorKind::BuildFailed,
                format!("cannot read {command_line}'s output: {error}"),
            )
        })?;
        if status.success() {
            return Ok(stdout);
        }
        Err(failed(command_line, status.code(), &format!("{stdout}\n{stderr}")))
    }

    /// Runs `program` and reports only whether it succeeded, its output passed on as progress.
    pub(crate) fn check(
        &self,
        program: &Path,
        arguments: &[OsString],
        directory: &Path,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<(), Error> {
        self.run(program, arguments, directory, progress).map(|_| ())
    }
}

fn describe(program: &Path, arguments: &[OsString]) -> String {
    let name = program.file_name().unwrap_or(program.as_os_str()).to_string_lossy().into_owned();
    std::iter::once(name)
        .chain(arguments.iter().map(|argument| argument.to_string_lossy().into_owned()))
        .collect::<Vec<_>>()
        .join(" ")
}

/// `BuildFailed` for a tool that exited with `status`, keeping the last lines of its output. When
/// Xcode refused a package macro nobody trusted on this Mac, the error names each macro and says
/// how to trust it; the whole output is searched, since the refusal may come long before the end.
fn failed(command_line: String, status: Option<i32>, output: &str) -> Error {
    let lines: Vec<&str> = output.lines().filter(|line| !line.trim().is_empty()).collect();
    let tail = lines[lines.len().saturating_sub(OUTPUT_LINES)..]
        .iter()
        .map(|line| (*line).to_string())
        .collect();
    let untrusted = untrusted_macros(output);
    let message = match name_macros(&untrusted) {
        None => format!("{command_line} failed"),
        Some(macros) => {
            format!("{command_line} failed: Xcode has not enabled {macros} on this Mac")
        }
    };
    let error = Error::new(ErrorKind::BuildFailed, message).with_details(ErrorDetails {
        command: Some(command_line),
        status: Some(status),
        output: Some(tail),
        output_streamed: true,
        ..Default::default()
    });
    if untrusted.is_empty() { error } else { error.recover(Recovery::TrustMacros) }
}

/// Each macro and its package that Xcode would not run, once each in the order Xcode named them,
/// from its `Macro "<name>" from package "<package>" must be enabled before it can be used`.
fn untrusted_macros(output: &str) -> Vec<(&str, &str)> {
    let mut found = Vec::new();
    for line in output.lines() {
        let refused = line.split_once("Macro \"").and_then(|(_, rest)| {
            let (name, rest) = rest.split_once("\" from package \"")?;
            let (package, rest) = rest.split_once('"')?;
            rest.trim_start()
                .starts_with("must be enabled before it can be used")
                .then_some((name, package))
        });
        if let Some(refused) = refused
            && !found.contains(&refused)
        {
            found.push(refused);
        }
    }
    found
}

/// "the macro A from package P", or "the macros A from package P, B from package Q and …".
fn name_macros(macros: &[(&str, &str)]) -> Option<String> {
    let named: Vec<String> =
        macros.iter().map(|(name, package)| format!("{name} from package {package}")).collect();
    match named.split_last()? {
        (only, []) => Some(format!("the macro {only}")),
        (last, rest) => Some(format!("the macros {} and {last}", rest.join(", "))),
    }
}

fn words(words: &[&str]) -> Vec<OsString> {
    words.iter().map(OsString::from).collect()
}

/// The scheme's selection: `-workspace`/`-project`, `-scheme`, `-configuration`, and the
/// generic iOS device destination.
fn selection(project: &Project) -> Vec<OsString> {
    let mut arguments: Vec<OsString> =
        project.container.xcodebuild_arguments().iter().map(|word| (*word).to_owned()).collect();
    arguments.extend(words(&[
        "-scheme",
        &project.scheme,
        "-configuration",
        &project.configuration,
    ]));
    arguments.extend(words(&["-destination", "generic/platform=iOS"]));
    arguments
}

/// What the project says about its app before anything is built.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct BuildSettings {
    pub bundle_id: Option<String>,
    pub version: Option<String>,
    /// Whether the entitlements file the target signs with uses iCloud containers.
    pub uses_icloud: bool,
}

/// `xcodebuild -showBuildSettings -json` for the scheme's app target, which reads and builds
/// nothing.
pub(crate) fn build_settings(
    tools: &Tools<'_>,
    xcodebuild: &Path,
    project: &Project,
) -> Result<BuildSettings, Error> {
    let mut arguments = words(&["-showBuildSettings", "-json"]);
    arguments.extend(selection(project));
    let output = tools.run(xcodebuild, &arguments, &project.directory, &mut |_| {})?;
    Ok(read_build_settings(&output))
}

fn read_build_settings(json: &str) -> BuildSettings {
    let targets: Vec<serde_json::Value> = serde_json::from_str(json).unwrap_or_default();
    let Some(settings) = targets
        .iter()
        .map(|target| &target["buildSettings"])
        .find(|settings| settings["WRAPPER_EXTENSION"] == "app")
    else {
        return BuildSettings::default();
    };
    let text =
        |key: &str| settings[key].as_str().filter(|value| !value.is_empty()).map(str::to_string);
    let entitlements = text("CODE_SIGN_ENTITLEMENTS").map(|file| {
        let base = text("PROJECT_DIR").or_else(|| text("SRCROOT")).unwrap_or_default();
        Path::new(&base).join(file)
    });
    let uses_icloud = entitlements
        .and_then(|path| Value::from_file(path).ok())
        .and_then(Value::into_dictionary)
        .is_some_and(|entitlements| declares_icloud(&entitlements));
    BuildSettings {
        bundle_id: text("PRODUCT_BUNDLE_IDENTIFIER"),
        version: text("MARKETING_VERSION"),
        uses_icloud,
    }
}

/// Whether entitlements name iCloud containers, whose data belongs to one iCloud environment.
pub(crate) fn declares_icloud(entitlements: &Dictionary) -> bool {
    entitlements
        .get("com.apple.developer.icloud-container-identifiers")
        .and_then(Value::as_array)
        .is_some_and(|containers| !containers.is_empty())
}

/// `xcodebuild archive`, signing for `team` with `build` as `CURRENT_PROJECT_VERSION`.
pub(crate) fn archive(
    tools: &Tools<'_>,
    xcodebuild: &Path,
    project: &Project,
    build: &str,
    archive_path: &Path,
    allow_provisioning_updates: bool,
    progress: &mut dyn FnMut(Progress<'_>),
) -> Result<(), Error> {
    let mut arguments = words(&["archive", "-quiet"]);
    arguments.extend(selection(project));
    arguments.push("-archivePath".into());
    arguments.push(archive_path.as_os_str().to_owned());
    if allow_provisioning_updates {
        arguments.push("-allowProvisioningUpdates".into());
    }
    arguments.push(format!("DEVELOPMENT_TEAM={}", project.team).into());
    arguments.push(format!("CURRENT_PROJECT_VERSION={build}").into());
    tools.check(xcodebuild, &arguments, &project.directory, progress)
}

/// The app inside an archive, `Products/Applications/<name>.app`.
pub(crate) fn archived_app(archive_path: &Path) -> Result<PathBuf, Error> {
    let applications = archive_path.join("Products/Applications");
    let apps: Vec<PathBuf> = std::fs::read_dir(&applications)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .map(|entry| entry.path())
                .filter(|path| path.extension() == Some(OsStr::new("app")))
                .collect()
        })
        .unwrap_or_default();
    match apps.as_slice() {
        [app] => Ok(app.clone()),
        _ => Err(Error::new(
            ErrorKind::BuildFailed,
            format!("the archive at {} does not hold exactly one app", archive_path.display()),
        )
        .with_details(ErrorDetails {
            path: Some(archive_path.to_path_buf()),
            ..Default::default()
        })),
    }
}

/// The archived app's `CFBundleVersion`.
pub(crate) fn archived_build(app: &Path) -> Result<Option<String>, Error> {
    let path = app.join("Info.plist");
    let info = Value::from_file(&path).map_err(|error| {
        Error::new(ErrorKind::BuildFailed, format!("cannot read {}: {error}", path.display()))
            .with_details(ErrorDetails { path: Some(path.clone()), ..Default::default() })
    })?;
    Ok(info
        .as_dictionary()
        .and_then(|info| info.get("CFBundleVersion"))
        .and_then(Value::as_string)
        .map(str::to_string))
}

/// Writes the export options for the project's export method and iCloud environment.
pub(crate) fn export_options(
    project: &Project,
    uses_icloud: bool,
    path: &Path,
) -> Result<(), Error> {
    let mut options = Dictionary::new();
    options.insert("method".into(), Value::String(project.export_method.xcode_name().into()));
    options.insert("teamID".into(), Value::String(project.team.clone()));
    options.insert("destination".into(), Value::String("export".into()));
    if uses_icloud && let Some(environment) = project.icloud_environment {
        options.insert(
            "iCloudContainerEnvironment".into(),
            Value::String(environment.as_str().into()),
        );
    }
    Value::Dictionary(options).to_file_xml(path).map_err(|error| {
        Error::precondition(format!("cannot write {}: {error}", path.display()))
            .with_details(ErrorDetails { path: Some(path.to_path_buf()), ..Default::default() })
    })
}

/// `xcodebuild -exportArchive`, and the one IPA it wrote.
#[expect(clippy::too_many_arguments, reason = "each argument is one input of the export")]
pub(crate) fn export(
    tools: &Tools<'_>,
    xcodebuild: &Path,
    project: &Project,
    archive_path: &Path,
    options: &Path,
    export_directory: &Path,
    allow_provisioning_updates: bool,
    progress: &mut dyn FnMut(Progress<'_>),
) -> Result<PathBuf, Error> {
    let mut arguments = words(&["-exportArchive", "-quiet"]);
    for (flag, path) in [
        ("-archivePath", archive_path),
        ("-exportPath", export_directory),
        ("-exportOptionsPlist", options),
    ] {
        arguments.push(flag.into());
        arguments.push(path.as_os_str().to_owned());
    }
    if allow_provisioning_updates {
        arguments.push("-allowProvisioningUpdates".into());
    }
    tools.check(xcodebuild, &arguments, &project.directory, progress)?;
    let ipas: Vec<PathBuf> = std::fs::read_dir(export_directory)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .map(|entry| entry.path())
                .filter(|path| path.extension() == Some(OsStr::new("ipa")))
                .collect()
        })
        .unwrap_or_default();
    match ipas.as_slice() {
        [ipa] => Ok(ipa.clone()),
        _ => Err(Error::new(
            ErrorKind::BuildFailed,
            format!(
                "xcodebuild -exportArchive did not write one IPA to {}",
                export_directory.display()
            ),
        )
        .with_details(ErrorDetails {
            path: Some(export_directory.to_path_buf()),
            ..Default::default()
        })),
    }
}

/// Whether Apple's tools verified an app, and why not when they could not run.
pub(crate) enum Verification {
    Verified,
    NotRun(String),
}

/// `codesign --verify --deep --strict` on the app and `security cms -D` on its profile, when both
/// tools are on `PATH`.
pub(crate) fn verify(
    tools: &Tools<'_>,
    app: &Path,
    directory: &Path,
    progress: &mut dyn FnMut(Progress<'_>),
) -> Result<Verification, Error> {
    let (Some(codesign), Some(security)) = (tools.find("codesign"), tools.find("security")) else {
        return Ok(Verification::NotRun(
            "codesign and security are not available on this machine".into(),
        ));
    };
    let mut arguments = words(&["--verify", "--deep", "--strict"]);
    arguments.push(app.as_os_str().to_owned());
    tools.check(&codesign, &arguments, directory, progress)?;
    let mut arguments = words(&["cms", "-D", "-i"]);
    arguments.push(app.join("embedded.mobileprovision").into_os_string());
    tools.run(&security, &arguments, directory, &mut |_| {})?;
    Ok(Verification::Verified)
}

/// Whether the container exists yet: one a preparation command generates may not.
pub(crate) fn exists(container: &Container) -> bool {
    container.path().exists()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_settings_come_from_the_app_target() {
        let directory = tempfile::tempdir().unwrap();
        let mut entitlements = Dictionary::new();
        entitlements.insert(
            "com.apple.developer.icloud-container-identifiers".into(),
            Value::Array(vec![Value::String("iCloud.com.example.boxie".into())]),
        );
        Value::Dictionary(entitlements)
            .to_file_xml(directory.path().join("Boxie.entitlements"))
            .unwrap();
        let json = serde_json::json!([
            { "target": "BoxieWidget", "buildSettings": { "WRAPPER_EXTENSION": "appex", "PRODUCT_BUNDLE_IDENTIFIER": "com.example.boxie.widget" } },
            { "target": "Boxie", "buildSettings": {
                "WRAPPER_EXTENSION": "app",
                "PRODUCT_BUNDLE_IDENTIFIER": "com.example.boxie",
                "MARKETING_VERSION": "1.2",
                "CODE_SIGN_ENTITLEMENTS": "Boxie.entitlements",
                "PROJECT_DIR": directory.path(),
            } },
        ]);
        let settings = read_build_settings(&json.to_string());
        assert_eq!(settings.bundle_id.as_deref(), Some("com.example.boxie"));
        assert_eq!(settings.version.as_deref(), Some("1.2"));
        assert!(settings.uses_icloud);
        assert_eq!(read_build_settings("not json"), BuildSettings::default());
    }

    /// Xcode's refusal of a macro, as `xcodebuild archive` prints it for one target.
    fn refusal(name: &str, package: &str, target: &str) -> String {
        format!(
            "/work/Boxie/Boxie.xcodeproj: error: Macro \"{name}\" from package \"{package}\" must be enabled before it can be used (in target '{target}' from project 'Boxie')"
        )
    }

    #[test]
    fn an_untrusted_macro_is_named_with_how_to_trust_it_even_before_the_tail() {
        let mut output = vec![refusal("StateMachineMacros", "StateMachine", "Boxie")];
        output.extend((1..=OUTPUT_LINES).map(|line| format!("note: line {line}")));
        let error = failed("xcodebuild archive".into(), Some(65), &output.join("\n"));
        assert_eq!(error.kind, ErrorKind::BuildFailed);
        assert_eq!(
            error.message,
            "xcodebuild archive failed: Xcode has not enabled the macro StateMachineMacros from package StateMachine on this Mac"
        );
        assert_eq!(error.recovery, [Recovery::TrustMacros]);
        assert_eq!(error.details.output.as_deref(), Some(&output[1..]), "the same tail as before");
        assert_eq!(error.details.status, Some(Some(65)));
    }

    #[test]
    fn several_untrusted_macros_are_each_named_once() {
        let output = [
            refusal("StateMachineMacros", "StateMachine", "Boxie"),
            refusal("CasePathsMacros", "swift-case-paths", "Boxie"),
            refusal("StateMachineMacros", "StateMachine", "BoxieWidget"),
            "** ARCHIVE FAILED **".into(),
        ];
        let error = failed("xcodebuild archive".into(), Some(65), &output.join("\n"));
        assert_eq!(
            error.message,
            "xcodebuild archive failed: Xcode has not enabled the macros StateMachineMacros from package StateMachine and CasePathsMacros from package swift-case-paths on this Mac"
        );
        assert_eq!(error.recovery, [Recovery::TrustMacros]);
    }

    #[test]
    fn other_build_failures_keep_the_plain_message() {
        let output = "error: Signing for \"Boxie\" requires a development team.\n\
                      warning: Macro \"StateMachineMacros\" from package \"StateMachine\" is deprecated\n\
                      ** ARCHIVE FAILED **";
        let error = failed("xcodebuild archive".into(), Some(65), output);
        assert_eq!(error.message, "xcodebuild archive failed");
        assert!(error.recovery.is_empty());
        assert_eq!(
            error.details.output.as_deref(),
            Some(&output.lines().map(str::to_string).collect::<Vec<_>>()[..])
        );
    }
}
