//! `pkg server devices`: members' enrolled devices, a page at a time, and the current builds that
//! do not cover them yet.

use crate::fake_server::DEVICE;
use crate::server_fixture::{ADMIN, BOXIE, CURRENT_BUILD, MEMBER, NEW_DEVICE, NOTES};
use crate::support::{Fixture, assert_matches_output_schema};

#[test]
fn devices_lists_every_members_devices_newest_first_with_the_builds_that_miss_them() {
    let fixture = Fixture::seeded();
    let page = fixture.json(&["server", "devices"]).success();
    assert_matches_output_schema(&["server", "devices"], &page);
    let newest = &page["items"][0];
    assert_eq!(newest["udid"], NEW_DEVICE);
    assert_eq!(newest["label"], "Noah's iPhone");
    assert_eq!(newest["member"]["email"], MEMBER);
    assert_eq!(newest["registration"]["state"], "enabled");
    assert_eq!(newest["pkgStatus"], "waiting-for-build");
    let missing: Vec<&str> = newest["missingApps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|app| app["bundleId"].as_str().unwrap())
        .collect();
    assert_eq!(missing, [BOXIE, NOTES]);
    assert_eq!(newest["missingApps"][0]["build"], CURRENT_BUILD);
    assert_eq!(page["items"][1]["udid"], DEVICE);
    assert_eq!(page["items"][1]["pkgStatus"], "ready");
    assert_eq!(page["hasMore"], false);
    assert!(fixture.server().requests_to("GET", "/api/devices")[0].param("pending").is_none());

    let text = fixture.run(&["server", "devices"]);
    let lines: Vec<&str> = text.text().lines().collect();
    let cells: Vec<&str> = lines[0].split("  ").map(str::trim).filter(|c| !c.is_empty()).collect();
    assert_eq!(cells, ["Noah's iPhone", NEW_DEVICE, MEMBER, "enabled", "waiting-for-build"]);
    assert_eq!(
        lines[1],
        format!("    not covered by Boxie 1.2 ({CURRENT_BUILD}) and Notes 2.0 (1700000000)")
    );
    assert!(lines[2].contains(DEVICE) && lines[2].contains(ADMIN), "{}", text.stdout);
    assert_eq!(lines.len(), 3, "{}", text.stdout);
}

#[test]
fn pending_lists_only_enabled_devices_a_current_build_misses() {
    let fixture = Fixture::seeded();
    fixture.server().state().add_device(MEMBER, "00008030-0011223344556677", "Old iPad", "failed");
    let page = fixture.json(&["server", "devices", "--pending", "--limit", "1"]).success();
    assert_matches_output_schema(&["server", "devices"], &page);
    let udids: Vec<&str> =
        page["items"].as_array().unwrap().iter().map(|d| d["udid"].as_str().unwrap()).collect();
    assert_eq!(udids, [NEW_DEVICE]);
    assert_eq!(page["pending"], true);
    let asked = fixture.server().requests_to("GET", "/api/devices").remove(0);
    assert_eq!((asked.param("pending"), asked.param("limit")), (Some("true"), Some("1")));

    let all = fixture.json(&["server", "devices"]).success();
    assert_eq!(all["items"][0]["registration"]["detail"], "Apple refused the device");
    let text = fixture.run(&["server", "devices", "--limit", "1"]);
    assert!(text.text().contains("failed: Apple refused the device"), "{}", text.stdout);
    assert!(
        text.text().ends_with("More devices: pkg server devices --cursor 1\n"),
        "{}",
        text.stdout
    );
}

#[test]
fn with_nothing_pending_the_page_says_every_build_covers_every_device() {
    let fixture = Fixture::seeded();
    fixture.server().state().devices.retain(|device| device.udid == DEVICE);
    let text = fixture.run(&["server", "devices", "--pending"]);
    let origin = fixture.server().origin();
    assert_eq!(
        text.text(),
        format!("Every current build on {origin} covers every enabled device.\n")
    );
}

#[test]
fn members_who_are_not_administrators_cannot_list_devices() {
    let fixture = Fixture::seeded();
    fixture.save_login(fixture.server(), MEMBER, true);
    fixture.json(&["server", "devices"]).assert_failed(4, "PERMISSION_DENIED");
    let text = fixture.run(&["server", "devices"]);
    assert_eq!(text.status, 4);
    assert!(text.stdout.is_empty() && text.stderr.starts_with("error: "), "{}", text.stderr);
}
