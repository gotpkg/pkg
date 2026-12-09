//! `pkg server list` and `pkg server info`: the fake server's catalog, a page at a time.

use crate::fake_server::DEVICE;
use crate::server_fixture::{BOXIE, CURRENT_BUILD, MEMBER, TEAM};
use crate::support::{Fixture, assert_matches_output_schema};

#[test]
fn list_reads_the_catalog_a_page_at_a_time() {
    let fixture = Fixture::seeded();
    let atlas = fixture.server().state().add_app(TEAM, "com.example.atlas", "Atlas");
    let first = fixture.json(&["server", "list", "--limit", "2"]).success();
    assert_matches_output_schema(&["server", "list"], &first);
    let names: Vec<&str> = first["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|app| app["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Atlas", "Boxie"]);
    assert_eq!(first["items"][0]["id"], atlas.as_str());
    assert!(first["items"][0]["current"].is_null());
    assert_eq!(first["items"][1]["current"]["build"], CURRENT_BUILD);
    assert_eq!(first["hasMore"], true);
    let cursor = first["nextCursor"].as_str().unwrap();

    let rest = fixture.json(&["server", "list", "--limit", "2", "--cursor", cursor]).success();
    assert_eq!(rest["items"][0]["name"], "Notes");
    assert_eq!(rest["hasMore"], false);
    assert!(rest["nextCursor"].is_null());
    let asked = fixture.server().requests_to("GET", "/api/apps").remove(1);
    assert_eq!((asked.param("limit"), asked.param("cursor")), (Some("2"), Some(cursor)));

    let text = fixture.run(&["server", "list", "--limit", "2"]);
    let text = text.text();
    assert!(text.contains("Atlas") && text.contains("no current build"), "{text}");
    assert!(text.contains(&format!("{BOXIE}  1.2 ({CURRENT_BUILD})  {TEAM}")), "{text}");
    assert!(text.ends_with(&format!("More apps: pkg server list --cursor {cursor}\n")), "{text}");
}

#[test]
fn info_describes_an_app_and_a_page_of_its_releases_newest_first() {
    let fixture = Fixture::seeded();
    let details = fixture.json(&["server", "info", BOXIE, "--limit", "1"]).success();
    assert_matches_output_schema(&["server", "info"], &details);
    assert_eq!(details["app"]["bundleId"], BOXIE);
    assert_eq!(details["app"]["newestRelease"]["build"], CURRENT_BUILD);
    let release = &details["releases"]["items"][0];
    assert_eq!(
        (release["version"].as_str(), release["current"].as_bool()),
        (Some("1.2"), Some(true))
    );
    assert_eq!(release["provisionedDevices"][0], DEVICE, "administrators see the devices");
    assert_eq!(details["releases"]["hasMore"], true);

    let id = details["app"]["id"].as_str().unwrap();
    let cursor = details["releases"]["nextCursor"].as_str().unwrap();
    let older = fixture.json(&["server", "info", id, "--limit", "1", "--cursor", cursor]).success();
    assert_eq!(older["releases"]["items"][0]["version"], "1.1");
    assert_eq!(older["releases"]["items"][0]["state"], "available");

    let text = fixture.run(&["server", "info", BOXIE, "--limit", "1"]);
    let text = text.text();
    assert!(text.starts_with(&format!("Boxie ({BOXIE}, team {TEAM})\nApp ID: {id}\n")), "{text}");
    assert!(
        text.contains(&format!("Current build: 1.2 ({CURRENT_BUILD}), profile expires 2027-11-20"))
    );
    assert!(
        text.contains(&format!("1.2 ({CURRENT_BUILD})  current, development, iOS 17.0 or later")),
        "{text}"
    );
    assert!(text.contains(&format!("devices (1): {DEVICE}")), "{text}");
    assert!(text.ends_with(&format!("More releases: pkg server info {BOXIE} --cursor {cursor}\n")));
}

#[test]
fn members_who_are_not_administrators_see_no_device_identifiers() {
    let fixture = Fixture::seeded();
    fixture.save_login(fixture.server(), MEMBER, true);
    let details = fixture.json(&["server", "info", BOXIE]).success();
    assert!(details["releases"]["items"][0]["provisionedDevices"].is_null(), "{details}");
    let text = fixture.run(&["server", "info", BOXIE]);
    assert!(!text.text().contains(DEVICE), "{}", text.stdout);
}

#[test]
fn a_bundle_identifier_apps_of_two_teams_use_is_ambiguous() {
    let fixture = Fixture::seeded();
    let other = fixture.server().state().add_app("ZYXWV98765", BOXIE, "Boxie (fork)");
    let error = fixture.json(&["server", "info", BOXIE]).assert_failed(2, "INVALID_ARGUMENT");
    let apps = error["details"]["apps"].as_array().unwrap();
    assert_eq!(apps.len(), 2, "{error}");
    assert!(apps.contains(&other.as_str().into()), "{error}");
    assert!(error["message"].as_str().unwrap().contains("app ID"), "{error}");
    let chosen = fixture.json(&["server", "info", &other]).success();
    assert_eq!(chosen["app"]["teamId"], "ZYXWV98765");
}

#[test]
fn an_app_the_server_does_not_have_is_not_found() {
    let fixture = Fixture::seeded();
    let error =
        fixture.json(&["server", "info", "com.example.nothing"]).assert_failed(3, "NOT_FOUND");
    assert!(error["suggestions"].to_string().contains("pkg server list"), "{error}");
}
