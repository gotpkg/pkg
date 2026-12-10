//! `pkg server groups` and its subcommands, and `pkg server apps access`, against the fake server:
//! names and IDs resolve alike, All members is never changed, refusals change nothing, and dry runs
//! only read.

use serde_json::json;

use crate::server_fixture::{ADMIN, BOXIE, FAMILY, INVITED, MEMBER, NOTES, TEAM};
use crate::support::{Fixture, assert_matches_output_schema};

/// The seeded group's ID.
fn family(fixture: &Fixture) -> String {
    fixture.server().state().group_named(FAMILY).expect("the seeded group").id.clone()
}

/// The IDs of the groups that may download the app with `bundle_id`.
fn app_groups(fixture: &Fixture, bundle_id: &str) -> Vec<String> {
    let state = fixture.server().state();
    state.apps.iter().find(|app| app.bundle_id == bundle_id).expect("the app").groups.clone()
}

/// Whether the server received only reads.
fn only_read(fixture: &Fixture) -> bool {
    fixture.server().requests().iter().all(|request| request.method == "GET")
}

#[test]
fn groups_lists_all_members_first_with_counts() {
    let fixture = Fixture::seeded();
    let page = fixture.json(&["server", "groups"]).success();
    assert_matches_output_schema(&["server", "groups"], &page);
    assert_eq!(
        page["items"][0],
        json!({
            "id": "all-members", "name": "All members", "description": null, "builtIn": true,
            "memberCount": 3, "appCount": 1,
        })
    );
    assert_eq!(page["items"][1]["id"], family(&fixture));
    assert_eq!(page["items"][1]["name"], FAMILY);
    assert_eq!(page["items"][1]["builtIn"], false);
    assert_eq!(page["items"][1]["memberCount"], 1);
    assert_eq!(page["items"][1]["appCount"], 1);
    assert_eq!(page["hasMore"], false);

    let text = fixture.run(&["server", "groups"]);
    let lines: Vec<&str> = text.text().lines().collect();
    assert!(lines[0].trim_start().starts_with("All members"), "{}", text.stdout);
    assert!(lines[0].contains("3 addresses") && lines[0].contains("1 app"), "{}", text.stdout);
    assert!(lines[1].trim_start().starts_with(FAMILY), "{}", text.stdout);
    assert!(lines[1].contains("1 address") && lines[1].contains("Everyone at home"), "{lines:?}");
    let more = fixture.run(&["server", "groups", "--limit", "1"]);
    assert!(
        more.text().ends_with("More groups: pkg server groups --cursor 1\n"),
        "{}",
        more.stdout
    );
}

#[test]
fn groups_create_makes_a_custom_group() {
    let fixture = Fixture::seeded();
    let receipt = fixture
        .json(&["server", "groups", "create", "Beta Testers", "--description", "Early builds"])
        .success();
    assert_matches_output_schema(&["server", "groups", "create"], &receipt);
    assert_eq!(receipt["status"], "completed");
    assert_eq!(receipt["name"], "Beta Testers");
    assert_eq!(receipt["description"], "Early builds");
    let id = fixture.server().state().group_named("beta testers").expect("the group").id.clone();
    assert_eq!(receipt["id"], id);
    let post = fixture.server().requests_to("POST", "/api/groups").remove(0);
    assert_eq!(post.json(), json!({ "name": "Beta Testers", "description": "Early builds" }));

    let text = fixture.run(&["server", "groups", "create", "Friends"]);
    assert!(text.text().starts_with("Created the group Friends"), "{}", text.stdout);
    let post = fixture.server().requests_to("POST", "/api/groups").pop().unwrap();
    assert_eq!(post.json(), json!({ "name": "Friends" }));
}

#[test]
fn groups_create_dry_run_reads_the_groups_and_changes_nothing() {
    let fixture = Fixture::seeded();
    let receipt =
        fixture.json(&["server", "groups", "create", "Beta Testers", "--dry-run"]).success();
    assert_eq!(receipt["status"], "dry-run");
    assert!(receipt["id"].is_null(), "{receipt}");
    let text = fixture.run(&["server", "groups", "create", "Beta Testers", "--dry-run"]);
    assert_eq!(
        text.text(),
        "Would create the group Beta Testers.\nDry run: nothing was changed.\n",
    );
    assert!(only_read(&fixture), "{:?}", fixture.server().requests());
    assert!(fixture.server().state().group_named("Beta Testers").is_none());
}

#[test]
fn a_name_another_group_has_is_a_conflict() {
    let fixture = Fixture::seeded();
    for name in [" family ", "ALL MEMBERS"] {
        for dry_run in [&["--dry-run"][..], &[]] {
            let args = [&["server", "groups", "create", name][..], dry_run].concat();
            let error = fixture.json(&args).assert_failed(3, "CONFLICT");
            assert_eq!(error["details"]["reason"], "group.name-taken", "{error}");
        }
    }
    let error = fixture
        .json(&["server", "groups", "rename", FAMILY, "all members", "--dry-run"])
        .assert_failed(3, "CONFLICT");
    assert_eq!(error["details"]["reason"], "group.name-taken", "{error}");
    assert_eq!(fixture.server().state().groups.len(), 1);
    assert_eq!(fixture.server().state().groups[0].name, FAMILY);
}

#[test]
fn groups_rename_renames_a_custom_group_named_by_name_or_id() {
    let fixture = Fixture::seeded();
    let id = family(&fixture);
    let receipt = fixture
        .json(&["server", "groups", "rename", "  fAmily ", "Close family", "--description", ""])
        .success();
    assert_matches_output_schema(&["server", "groups", "rename"], &receipt);
    assert_eq!(
        (receipt["id"].as_str(), receipt["previousName"].as_str(), receipt["name"].as_str()),
        (Some(id.as_str()), Some(FAMILY), Some("Close family"))
    );
    assert!(receipt["description"].is_null(), "{receipt}");
    let patch = fixture.server().requests_to("PATCH", "/api/groups/").remove(0);
    assert_eq!(patch.path, format!("/api/groups/{id}"));
    assert_eq!(patch.header("content-type"), Some("application/merge-patch+json"));
    assert_eq!(patch.json(), json!({ "name": "Close family", "description": "" }));

    let text = fixture.run(&["server", "groups", "rename", &id, "Kin"]);
    assert_eq!(text.text(), "Renamed Close family to Kin.\n");
    let patch = fixture.server().requests_to("PATCH", "/api/groups/").pop().unwrap();
    assert_eq!(patch.json(), json!({ "name": "Kin" }));

    let dry = fixture.run(&["server", "groups", "rename", "kin", "Folks", "--dry-run"]);
    assert_eq!(dry.text(), "Would rename Kin to Folks.\nDry run: nothing was changed.\n");
    assert_eq!(fixture.server().requests_to("PATCH", "/api/groups/").len(), 2);
    assert_eq!(fixture.server().state().groups[0].name, "Kin");
}

#[test]
fn all_members_is_never_renamed_deleted_or_edited() {
    let fixture = Fixture::seeded();
    let refusals: [&[&str]; 4] = [
        &["server", "groups", "rename", "All members", "Everyone"],
        &["server", "groups", "delete", "all-members"],
        &["server", "groups", "members", "add", "all members", INVITED],
        &["server", "groups", "members", "remove", "All Members", MEMBER],
    ];
    for args in refusals {
        for dry_run in [&["--dry-run"][..], &[]] {
            let error = fixture.json(&[args, dry_run].concat()).assert_failed(3, "CONFLICT");
            assert_eq!(error["details"]["reason"], "group.built-in", "{args:?}: {error}");
        }
    }
    assert!(only_read(&fixture), "{:?}", fixture.server().requests());
}

#[test]
fn a_group_the_server_does_not_have_is_not_found() {
    let fixture = Fixture::seeded();
    let missing: [&[&str]; 6] = [
        &["server", "groups", "rename", "Strangers", "Friends"],
        &["server", "groups", "delete", "Strangers"],
        &["server", "groups", "members", "Strangers"],
        &["server", "groups", "members", "add", "Strangers", INVITED],
        &["server", "apps", "access", BOXIE, "--group", "Strangers"],
        &["server", "members", "add", "jo@example.com", "--group", "Strangers"],
    ];
    for args in missing {
        let error = fixture.json(args).assert_failed(3, "NOT_FOUND");
        assert_eq!(error["details"]["value"], "Strangers", "{args:?}: {error}");
        assert!(
            error["suggestions"].as_array().unwrap().iter().any(|hint| hint == "pkg server groups"),
            "{error}"
        );
    }
    assert!(only_read(&fixture), "{:?}", fixture.server().requests());
}

#[test]
fn groups_delete_names_the_apps_left_to_administrators_only() {
    let fixture = Fixture::seeded();
    let id = family(&fixture);
    let before = fixture.snapshot();
    let dry = fixture.json(&["server", "groups", "delete", FAMILY, "--dry-run"]).success();
    assert_matches_output_schema(&["server", "groups", "delete"], &dry);
    assert_eq!(dry["status"], "dry-run");
    assert_eq!(dry["group"], json!({ "id": id, "name": FAMILY, "builtIn": false }));
    assert_eq!(dry["apps"][0]["name"], "Notes");
    assert_eq!(dry["apps"][0]["administratorOnly"], true);
    let text = fixture.run(&["server", "groups", "delete", FAMILY, "--dry-run"]);
    let text = text.text();
    assert!(text.starts_with("Would delete the group Family."), "{text}");
    assert!(text.contains("Notes") && text.contains("administrators only"), "{text}");
    assert!(text.ends_with("Dry run: nothing was changed.\n"), "{text}");
    assert!(only_read(&fixture), "{:?}", fixture.server().requests());
    assert_eq!(fixture.snapshot(), before);
    assert_eq!(app_groups(&fixture, NOTES), std::slice::from_ref(&id));

    let receipt = fixture.json(&["server", "groups", "delete", &id]).success();
    assert_eq!(receipt["status"], "completed");
    assert_eq!(receipt["apps"], dry["apps"]);
    assert!(fixture.server().state().group_named(FAMILY).is_none());
    assert!(app_groups(&fixture, NOTES).is_empty());
}

#[test]
fn groups_members_lists_a_groups_addresses() {
    let fixture = Fixture::seeded();
    let id = family(&fixture);
    let page = fixture.json(&["server", "groups", "members", FAMILY]).success();
    assert_matches_output_schema(&["server", "groups", "members"], &page);
    assert_eq!(page["group"]["id"], id);
    let emails: Vec<&str> = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["email"].as_str().unwrap())
        .collect();
    assert_eq!(emails, [MEMBER]);
    assert_eq!(page["items"][0]["groups"][0]["name"], FAMILY);

    let everyone = fixture.json(&["server", "groups", "members", "All members"]).success();
    assert_eq!(everyone["items"].as_array().unwrap().len(), 3);
    let text = fixture.run(&["server", "groups", "members", "all members", "--limit", "1"]);
    let text = text.text();
    assert!(text.trim_start().starts_with(ADMIN), "{text}");
    assert!(
        text.ends_with("More addresses: pkg server groups members all-members --cursor 1\n"),
        "{text}"
    );
}

#[test]
fn groups_members_add_checks_every_address_before_changing_anything() {
    let fixture = Fixture::seeded();
    fixture.server().state().add_member("pat@example.com", "member", "disabled");
    let error = fixture
        .json(&["server", "groups", "members", "add", FAMILY, INVITED, "nobody@example.com"])
        .assert_failed(3, "NOT_FOUND");
    assert_eq!(error["details"]["value"], "nobody@example.com", "{error}");
    let error = fixture
        .json(&["server", "groups", "members", "add", FAMILY, INVITED, "pat@example.com"])
        .assert_failed(3, "CONFLICT");
    assert_eq!(error["details"]["reason"], "member.disabled", "{error}");
    assert!(fixture.server().requests_to("PUT", "/api/groups/").is_empty());

    let dry = fixture
        .json(&["server", "groups", "members", "add", FAMILY, INVITED, MEMBER, "--dry-run"])
        .success();
    assert_eq!(dry["status"], "dry-run");
    assert_eq!(
        dry["addresses"],
        json!([
            { "email": INVITED, "outcome": "added" },
            { "email": MEMBER, "outcome": "already-in-group" },
        ])
    );
    assert!(only_read(&fixture), "{:?}", fixture.server().requests());

    let receipt = fixture
        .json(&["server", "groups", "members", "add", FAMILY, " Sam@Example.com ", MEMBER])
        .success();
    assert_matches_output_schema(&["server", "groups", "members", "add"], &receipt);
    assert_eq!(receipt["addresses"], dry["addresses"]);
    let members = fixture.server().state().group_named(FAMILY).unwrap().members.clone();
    assert!(members.contains(&INVITED.to_string()), "{members:?}");

    let text = fixture.run(&["server", "groups", "members", "add", FAMILY, INVITED]);
    assert_eq!(text.text(), format!("{INVITED} was already in Family.\n"));
}

#[test]
fn groups_members_remove_reports_each_address() {
    let fixture = Fixture::seeded();
    fixture
        .json(&["server", "groups", "members", "remove", FAMILY, MEMBER, "nobody@example.com"])
        .assert_failed(3, "NOT_FOUND");
    assert!(fixture.server().requests_to("DELETE", "/api/groups/").is_empty());

    let receipt =
        fixture.json(&["server", "groups", "members", "remove", FAMILY, MEMBER, INVITED]).success();
    assert_matches_output_schema(&["server", "groups", "members", "remove"], &receipt);
    assert_eq!(
        receipt["addresses"],
        json!([
            { "email": MEMBER, "outcome": "removed" },
            { "email": INVITED, "outcome": "not-in-group" },
        ])
    );
    assert!(fixture.server().state().group_named(FAMILY).unwrap().members.is_empty());
    let text = fixture.run(&["server", "groups", "members", "remove", FAMILY, MEMBER]);
    assert_eq!(text.text(), format!("{MEMBER} was not in Family.\n"));
}

#[test]
fn apps_access_shows_and_replaces_an_apps_groups() {
    let fixture = Fixture::seeded();
    let id = family(&fixture);
    let shown = fixture.json(&["server", "apps", "access", NOTES]).success();
    assert_matches_output_schema(&["server", "apps", "access"], &shown);
    assert_eq!(shown["outcome"], "shown");
    assert_eq!(shown["app"]["bundleId"], NOTES);
    assert_eq!(shown["groups"], json!([{ "id": id, "name": FAMILY, "builtIn": false }]));
    assert_eq!(shown["administratorOnly"], false);
    assert!(shown["previousGroups"].is_null());
    let text = fixture.run(&["server", "apps", "access", NOTES]);
    assert_eq!(
        text.text(),
        "Notes (com.example.notes) can be downloaded by administrators and Family.\n"
    );

    let testers = fixture.server().state().add_group("Beta Testers", None);
    let changed = fixture
        .json(&["server", "apps", "access", BOXIE, "--group", "family", "--group", "Beta Testers"])
        .success();
    assert_eq!(changed["outcome"], "changed");
    assert_eq!(changed["previousGroups"][0]["id"], "all-members");
    let names: Vec<&str> =
        changed["groups"].as_array().unwrap().iter().map(|g| g["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Beta Testers", FAMILY]);
    let put = fixture.server().requests_to("PUT", "/api/apps/").remove(0);
    assert_eq!(put.json(), json!({ "groupIds": [id, testers] }));
    assert_eq!(app_groups(&fixture, BOXIE), [id.clone(), testers.clone()]);

    let again = fixture
        .json(&["server", "apps", "access", BOXIE, "--group", &testers, "--group", FAMILY])
        .success();
    assert_eq!(again["outcome"], "unchanged");
    assert_eq!(fixture.server().requests_to("PUT", "/api/apps/").len(), 1);

    let everyone = fixture.run(&["server", "apps", "access", BOXIE, "--group", "All members"]);
    assert_eq!(
        everyone.text(),
        "Administrators and All members can download Boxie (com.example.boxie) now; before, \
         administrators, Beta Testers and Family.\n"
    );
    let put = fixture.server().requests_to("PUT", "/api/apps/").pop().unwrap();
    assert_eq!(put.json(), json!({ "groupIds": ["all-members"] }));

    let text = fixture.run(&["server", "apps", "access", BOXIE, "--clear"]);
    assert_eq!(
        text.text(),
        "Only administrators can see and download Boxie (com.example.boxie) now; before, All \
         members could.\n"
    );
    let put = fixture.server().requests_to("PUT", "/api/apps/").pop().unwrap();
    assert_eq!(put.json(), json!({ "groupIds": [] }));
    let shown = fixture.json(&["server", "apps", "access", BOXIE]).success();
    assert_eq!(
        (shown["administratorOnly"].as_bool(), shown["groups"].clone()),
        (Some(true), json!([]))
    );
}

/// Asserts the refusal of All members named together with a custom group, in both renderings.
fn assert_all_members_combined_refused(fixture: &Fixture, args: &[&str]) {
    let error = fixture.json(args).assert_failed(2, "INVALID_ARGUMENT");
    assert_eq!(error["details"]["reason"], "app.all-members-combined", "{error}");
    assert_eq!(error["details"]["argument"], "group", "{error}");
    assert!(
        error["message"].as_str().unwrap().contains("All members already includes everyone"),
        "{error}"
    );
    assert!(
        error["suggestions"].to_string().contains(r#"--group \"All members\" alone"#),
        "{error}"
    );
    let text = fixture.run(args);
    assert_eq!(text.status, 2, "{}", text.stderr);
    assert!(text.stdout.is_empty(), "{}", text.stdout);
    assert!(text.stderr.contains("error: ") && text.stderr.contains("hint: "), "{}", text.stderr);
}

#[test]
fn all_members_is_never_combined_with_a_custom_group() {
    let fixture = Fixture::seeded();
    for dry_run in [&["--dry-run"][..], &[]] {
        let boxie = [
            &["server", "apps", "access", BOXIE, "--group", "All members", "--group", FAMILY][..],
            dry_run,
        ]
        .concat();
        assert_all_members_combined_refused(&fixture, &boxie);
        let notes = [
            &["server", "apps", "access", NOTES, "--group", "family", "--group", "all-members"][..],
            dry_run,
        ]
        .concat();
        assert_all_members_combined_refused(&fixture, &notes);
    }
    assert!(only_read(&fixture), "{:?}", fixture.server().requests());
    assert_eq!(app_groups(&fixture, BOXIE), ["all-members".to_string()]);
    assert_eq!(app_groups(&fixture, NOTES), [family(&fixture)]);
}

#[test]
fn the_servers_refusal_to_combine_all_members_reads_the_same() {
    let fixture = Fixture::seeded();
    fixture.server().state().faults.all_members_listed_as_custom = true;
    assert_all_members_combined_refused(
        &fixture,
        &["server", "apps", "access", BOXIE, "--group", "All members", "--group", FAMILY],
    );
    assert_eq!(fixture.server().requests_to("PUT", "/api/apps/").len(), 2, "the server refused");
    assert_eq!(app_groups(&fixture, BOXIE), ["all-members".to_string()]);
}

#[test]
fn apps_access_dry_run_reports_the_change_and_writes_nothing() {
    let fixture = Fixture::seeded();
    let receipt = fixture
        .json(&["server", "apps", "access", BOXIE, "--group", FAMILY, "--dry-run"])
        .success();
    assert_eq!(
        (receipt["status"].as_str(), receipt["outcome"].as_str()),
        (Some("dry-run"), Some("changed"))
    );
    assert_eq!(receipt["groups"][0]["name"], FAMILY);
    assert_eq!(receipt["previousGroups"][0]["name"], "All members");
    let text = fixture.run(&["server", "apps", "access", BOXIE, "--group", FAMILY, "--dry-run"]);
    let text = text.text();
    assert!(
        text.starts_with(
            "Would let administrators and Family download Boxie (com.example.boxie), instead of \
             administrators and All members."
        ),
        "{text}"
    );
    assert!(text.contains("the server refuses to take All members off its pkg app"), "{text}");
    assert!(text.ends_with("Dry run: nothing was changed.\n"), "{text}");
    assert!(only_read(&fixture), "{:?}", fixture.server().requests());
    assert_eq!(app_groups(&fixture, BOXIE), ["all-members".to_string()]);
}

#[test]
fn group_and_clear_together_are_an_invalid_argument() {
    let fixture = Fixture::seeded();
    let error = fixture
        .json(&["server", "apps", "access", BOXIE, "--group", FAMILY, "--clear"])
        .assert_failed(2, "INVALID_ARGUMENT");
    assert_eq!(error["details"]["argument"], "clear", "{error}");
    assert!(fixture.server().requests().is_empty());
}

#[test]
fn the_servers_pkg_app_keeps_all_members() {
    let fixture = Fixture::seeded();
    fixture.server().state().pkg_app = Some((TEAM.into(), BOXIE.into()));
    for args in [&["--group", FAMILY][..], &["--clear"]] {
        let all = [&["server", "apps", "access", BOXIE][..], args].concat();
        let error = fixture.json(&all).assert_failed(3, "CONFLICT");
        assert_eq!(error["details"]["reason"], "app.all-members-required", "{error}");
    }
    assert_eq!(app_groups(&fixture, BOXIE), ["all-members".to_string()]);
    fixture.json(&["server", "apps", "access", BOXIE, "--group", "All members"]).success();
}

#[test]
fn apps_access_names_an_app_as_server_info_does() {
    let fixture = Fixture::seeded();
    let boxie =
        fixture.server().state().apps.iter().find(|app| app.bundle_id == BOXIE).unwrap().id.clone();
    let by_id = fixture.json(&["server", "apps", "access", &boxie]).success();
    assert_eq!(by_id["app"]["id"], boxie);
    fixture.server().state().add_app("ZYXWV54321", BOXIE, "Boxie");
    let error = fixture
        .json(&["server", "apps", "access", BOXIE, "--clear"])
        .assert_failed(2, "INVALID_ARGUMENT");
    assert_eq!(error["details"]["apps"].as_array().map(Vec::len), Some(2), "{error}");
    fixture
        .json(&["server", "apps", "access", "com.example.nothing"])
        .assert_failed(3, "NOT_FOUND");
    assert!(fixture.server().requests_to("PUT", "/api/apps/").is_empty());
}

#[test]
fn a_member_who_is_not_an_administrator_may_not_manage_groups_or_access() {
    let fixture = Fixture::seeded();
    fixture.save_login(fixture.server(), MEMBER, true);
    let denied: [&[&str]; 5] = [
        &["server", "groups"],
        &["server", "groups", "create", "Mine"],
        &["server", "groups", "members", "add", FAMILY, INVITED],
        &["server", "apps", "access", BOXIE],
        &["server", "apps", "access", BOXIE, "--clear"],
    ];
    for args in denied {
        fixture.json(args).assert_failed(4, "PERMISSION_DENIED");
    }
    assert_eq!(fixture.server().state().groups.len(), 1);
    assert_eq!(app_groups(&fixture, BOXIE), ["all-members".to_string()]);
}
