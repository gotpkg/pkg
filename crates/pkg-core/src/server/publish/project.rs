//! `pkg-server.toml` and the request's build inputs, merged into exactly what to build.

use std::path::{Path, PathBuf};

use toml_edit::{Document, Item, Value};

use super::request::{ExportMethod, ICloudEnvironment, XcodeInputs};
use crate::{Error, ErrorDetails};

/// The project file `server_publish` reads in the request's directory.
pub(crate) const PROJECT_FILE: &str = "pkg-server.toml";

/// Whether to archive a workspace or a project, and which.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Container {
    Workspace(PathBuf),
    Project(PathBuf),
}

impl Container {
    pub(crate) fn path(&self) -> &Path {
        match self {
            Container::Workspace(path) | Container::Project(path) => path,
        }
    }

    /// `-workspace <path>` or `-project <path>`.
    pub(crate) fn xcodebuild_arguments(&self) -> [&std::ffi::OsStr; 2] {
        match self {
            Container::Workspace(path) => ["-workspace".as_ref(), path.as_os_str()],
            Container::Project(path) => ["-project".as_ref(), path.as_os_str()],
        }
    }
}

/// Everything a build from Xcode needs, with nothing left to guess.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Project {
    pub directory: PathBuf,
    pub container: Container,
    pub scheme: String,
    pub configuration: String,
    pub team: String,
    pub export_method: ExportMethod,
    pub icloud_environment: Option<ICloudEnvironment>,
    pub description: Option<String>,
    /// A program and its arguments, run in `directory` before archiving.
    pub prepare: Option<Vec<String>>,
    /// Read the server's presence schemes before `prepare` and hand them to it; only the file
    /// sets this, and only with `prepare`.
    pub presence_schemes_from_server: bool,
}

/// `pkg-server.toml` as written; every field is optional until merged with the request.
#[derive(Debug, Default, PartialEq, Eq)]
struct File {
    workspace: Option<String>,
    project: Option<String>,
    scheme: Option<String>,
    configuration: Option<String>,
    team: Option<String>,
    export_method: Option<ExportMethod>,
    icloud_environment: Option<ICloudEnvironment>,
    description: Option<String>,
    prepare: Option<Vec<String>>,
    presence_schemes_from_server: Option<bool>,
}

/// Reads `pkg-server.toml` in `inputs.directory`, when it exists, and lets every input the
/// request sets override it.
///
/// # Errors
///
/// `InvalidArgument` for a malformed file or a missing or contradictory input.
pub(crate) fn resolve(inputs: &XcodeInputs) -> Result<Project, Error> {
    let path = inputs.directory.join(PROJECT_FILE);
    let file = match std::fs::read_to_string(&path) {
        Ok(text) => parse(&text).map_err(|problem| invalid(&path, &problem))?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => File::default(),
        Err(error) => {
            return Err(Error::precondition(format!("cannot read {}: {error}", path.display()))
                .with_details(ErrorDetails { path: Some(path), ..Default::default() }));
        }
    };
    merge(inputs, file).map_err(|problem| invalid(&path, &problem))
}

fn invalid(path: &Path, problem: &str) -> Error {
    Error::invalid_argument(problem.to_string())
        .with_details(ErrorDetails { path: Some(path.to_path_buf()), ..Default::default() })
}

fn merge(inputs: &XcodeInputs, file: File) -> Result<Project, String> {
    let directory = inputs.directory.clone();
    let in_directory = |path: &Path| directory.join(path);
    let container = match (&inputs.workspace, &inputs.project) {
        (Some(workspace), None) => Container::Workspace(in_directory(workspace)),
        (None, Some(project)) => Container::Project(in_directory(project)),
        (Some(_), Some(_)) => return Err("pass --workspace or --project, not both".into()),
        (None, None) => match (file.workspace, file.project) {
            (Some(workspace), None) => Container::Workspace(in_directory(Path::new(&workspace))),
            (None, Some(project)) => Container::Project(in_directory(Path::new(&project))),
            (Some(_), Some(_)) => {
                return Err(format!(
                    "{PROJECT_FILE} names both a workspace and a project; keep one"
                ));
            }
            (None, None) => {
                return Err(format!(
                    "name the Xcode workspace or project: `workspace = \"App.xcworkspace\"` in \
                     {PROJECT_FILE}, or --workspace"
                ));
            }
        },
    };
    let scheme = inputs.scheme.clone().or(file.scheme).ok_or_else(|| {
        format!("name the scheme to archive: `scheme = \"App\"` in {PROJECT_FILE}, or --scheme")
    })?;
    let team = inputs.team.clone().or(file.team).ok_or_else(|| {
        format!("name the signing team: `team = \"ABCDE12345\"` in {PROJECT_FILE}, or --team")
    })?;
    if team.is_empty() || !team.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return Err(format!("{team} is not an Apple developer team ID, such as ABCDE12345"));
    }
    let presence_schemes_from_server = file.presence_schemes_from_server.unwrap_or(false);
    if presence_schemes_from_server && file.prepare.is_none() {
        return Err(format!(
            "`presence-schemes-from-server = true` in {PROJECT_FILE} needs `prepare`, the only \
             step that receives the schemes"
        ));
    }
    Ok(Project {
        container,
        scheme,
        configuration: inputs
            .configuration
            .clone()
            .or(file.configuration)
            .unwrap_or_else(|| "Release".into()),
        team,
        export_method: inputs.export_method.or(file.export_method).unwrap_or_default(),
        icloud_environment: inputs.icloud_environment.or(file.icloud_environment),
        description: file.description,
        prepare: file.prepare,
        presence_schemes_from_server,
        directory,
    })
}

fn parse(text: &str) -> Result<File, String> {
    let document: Document<&str> =
        Document::parse(text).map_err(|error| format!("{PROJECT_FILE} is not TOML: {error}"))?;
    let mut file = File::default();
    for (key, item) in document.as_table().iter() {
        let text = || string(key, item);
        match key {
            "workspace" => file.workspace = Some(text()?),
            "project" => file.project = Some(text()?),
            "scheme" => file.scheme = Some(text()?),
            "configuration" => file.configuration = Some(text()?),
            "team" => file.team = Some(text()?),
            "description" => file.description = Some(text()?),
            "export-method" => {
                file.export_method = Some(match text()?.as_str() {
                    "development" => ExportMethod::Development,
                    "ad-hoc" => ExportMethod::AdHoc,
                    other => {
                        return Err(format!(
                            "export-method is `development` or `ad-hoc`, not `{other}`"
                        ));
                    }
                });
            }
            "icloud-environment" => {
                file.icloud_environment = Some(match text()?.as_str() {
                    "Development" => ICloudEnvironment::Development,
                    "Production" => ICloudEnvironment::Production,
                    other => {
                        return Err(format!(
                            "icloud-environment is `Development` or `Production`, not `{other}`"
                        ));
                    }
                });
            }
            "prepare" => file.prepare = Some(arguments(item)?),
            "presence-schemes-from-server" => {
                file.presence_schemes_from_server = Some(item.as_bool().ok_or_else(|| {
                    format!(
                        "`presence-schemes-from-server` in {PROJECT_FILE} must be true or false"
                    )
                })?);
            }
            other => {
                return Err(format!("{PROJECT_FILE} has an unknown key `{other}`"));
            }
        }
    }
    Ok(file)
}

fn string(key: &str, item: &Item) -> Result<String, String> {
    item.as_str()
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| format!("`{key}` in {PROJECT_FILE} must be a non-empty string"))
}

fn arguments(item: &Item) -> Result<Vec<String>, String> {
    let problem = || {
        format!(
            "`prepare` in {PROJECT_FILE} must list a program and its arguments, such as \
             [\"tuist\", \"generate\", \"--no-open\"]"
        )
    };
    let array = item.as_array().ok_or_else(problem)?;
    let words: Vec<String> = array
        .iter()
        .map(Value::as_str)
        .map(|word| word.map(str::to_string))
        .collect::<Option<_>>()
        .ok_or_else(problem)?;
    if words.first().is_none_or(String::is_empty) {
        return Err(problem());
    }
    Ok(words)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = r#"
workspace = "Boxie.xcworkspace"
scheme = "Boxie"
configuration = "Release"
team = "ABCDE12345"
export-method = "development"
icloud-environment = "Development"
description = "Shared photo boxes"
prepare = ["tuist", "generate", "--no-open"]
"#;

    fn inputs() -> XcodeInputs {
        XcodeInputs { directory: PathBuf::from("/work/Boxie"), ..XcodeInputs::default() }
    }

    #[test]
    fn the_file_says_what_to_build() {
        let project = merge(&inputs(), parse(FILE).unwrap()).unwrap();
        assert_eq!(project.container, Container::Workspace("/work/Boxie/Boxie.xcworkspace".into()));
        assert_eq!(project.scheme, "Boxie");
        assert_eq!(project.team, "ABCDE12345");
        assert_eq!(project.export_method, ExportMethod::Development);
        assert_eq!(project.icloud_environment, Some(ICloudEnvironment::Development));
        assert_eq!(
            project.prepare.as_deref(),
            Some(&["tuist".to_string(), "generate".into(), "--no-open".into()][..])
        );
    }

    #[test]
    fn request_inputs_override_the_file_one_by_one() {
        let request = XcodeInputs {
            project: Some("Other.xcodeproj".into()),
            team: Some("ZYXWV98765".into()),
            export_method: Some(ExportMethod::AdHoc),
            ..inputs()
        };
        let project = merge(&request, parse(FILE).unwrap()).unwrap();
        assert_eq!(project.container, Container::Project("/work/Boxie/Other.xcodeproj".into()));
        assert_eq!(project.team, "ZYXWV98765");
        assert_eq!(project.export_method, ExportMethod::AdHoc);
        assert_eq!(project.scheme, "Boxie");
    }

    #[test]
    fn flags_alone_need_no_file_and_default_to_a_development_release_build() {
        let request = XcodeInputs {
            workspace: Some("Boxie.xcworkspace".into()),
            scheme: Some("Boxie".into()),
            team: Some("ABCDE12345".into()),
            ..inputs()
        };
        let project = merge(&request, File::default()).unwrap();
        assert_eq!(project.configuration, "Release");
        assert_eq!(project.export_method, ExportMethod::Development);
        assert_eq!(project.icloud_environment, None);
        assert_eq!(project.prepare, None);
        assert!(!project.presence_schemes_from_server);
    }

    #[test]
    fn presence_schemes_are_a_boolean_only_the_file_sets_and_need_prepare() {
        let asking = format!("{FILE}presence-schemes-from-server = true\n");
        assert!(merge(&inputs(), parse(&asking).unwrap()).unwrap().presence_schemes_from_server);
        let declining = format!("{FILE}presence-schemes-from-server = false\n");
        assert!(
            !merge(&inputs(), parse(&declining).unwrap()).unwrap().presence_schemes_from_server
        );
        let unprepared: String = asking
            .lines()
            .filter(|line| !line.starts_with("prepare"))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(merge(&inputs(), parse(&unprepared).unwrap()).unwrap_err().contains("prepare"));
        for value in ["\"true\"", "1", "[true]"] {
            let problem = parse(&format!("presence-schemes-from-server = {value}")).unwrap_err();
            assert!(problem.contains("true or false"), "{value}: {problem}");
        }
    }

    #[test]
    fn nothing_is_guessed() {
        let without = |key: &str| {
            let text: String =
                FILE.lines().filter(|line| !line.starts_with(key)).collect::<Vec<_>>().join("\n");
            merge(&inputs(), parse(&text).unwrap()).unwrap_err()
        };
        assert!(without("scheme").contains("scheme"));
        assert!(without("team").contains("team"));
        assert!(without("workspace").contains("workspace"));
        let both = format!("{FILE}project = \"Boxie.xcodeproj\"\n");
        assert!(merge(&inputs(), parse(&both).unwrap()).unwrap_err().contains("both"));
    }

    #[test]
    fn malformed_files_are_refused() {
        for text in [
            "scheme = 3",
            "schemes = \"Boxie\"",
            "export-method = \"enterprise\"",
            "icloud-environment = \"development\"",
            "prepare = \"tuist generate\"",
            "prepare = []",
            "scheme = \"\"",
            "scheme = ",
        ] {
            assert!(parse(text).is_err(), "{text}");
        }
    }
}
