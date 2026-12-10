//! `pkg server members`, `members add`, and `members remove`: the fake server's allow list. Only
//! `--print-link` prints an invitation link, and dry runs send and change nothing.

use crate::server_fixture::{ADMIN, FAMILY, INVITED, MEMBER};
use crate::support::{Fixture, assert_matches_output_schema};

/// Whether the server received anything but reads of the allow list.
fn only_read(fixture: &Fixture) -> bool {
    fixture.server().requests().iter().all(|request| request.is("GET", "/api/members"))
}

#[test]
fn members_lists_each_address_with_its_state_and_role() {
    let fixture = Fixture::seeded();
    let page = fixture.json(&["server", "members", "--limit", "2"]).success();
    assert_matches_output_schema(&["server", "members"], &page);
    assert_eq!(page["items"][0]["email"], ADMIN);
    assert_eq!(page["items"][0]["role"], "administrator");
    assert_eq!(page["items"][1]["email"], MEMBER);
    assert_eq!(page["hasMore"], true);
    let rest = fixture.json(&["server", "members", "--cursor", "2"]).success();
    assert_eq!(rest["items"][0]["state"], "invited");
    assert!(rest["items"][0]["invitationExpiresAt"].is_string());

    let text = fixture.run(&["server", "members"]);
    let rows: Vec<Vec<&str>> = text
        .text()
        .lines()
        .map(|line| line.split("  ").map(str::trim).filter(|cell| !cell.is_empty()).collect())
        .collect();
    assert_eq!(rows[0], [ADMIN, "active", "administrator", "Mark"]);
    assert_eq!(rows[2], [INVITED, "invited until 2026-12-15", "member"]);
    let more = fixture.run(&["server", "members", "--limit", "1"]);
    assert!(
        more.text().ends_with("More members: pkg server members --cursor 1\n"),
        "{}",
        more.stdout
    );
}

#[test]
fn members_add_emails_an_invitation_and_prints_no_link() {
    let fixture = Fixture::seeded();
    let outcome = fixture.json(&["server", "members", "add", " Pat@Example.com "]);
    let receipt = outcome.success();
    assert_matches_output_schema(&["server", "members", "add"], &receipt);
    assert_eq!(receipt["email"], "pat@example.com");
    assert_eq!(
        (receipt["outcome"].as_str(), receipt["delivery"].as_str()),
        (Some("added"), Some("email"))
    );
    assert_eq!(receipt["emailSent"], true);
    assert!(receipt["invitationUrl"].is_null());
    let put = fixture.server().requests_to("PUT", "/api/members/").remove(0);
    assert_eq!(put.path, "/api/members/pat%40example.com");
    assert_eq!(put.json(), serde_json::json!({ "delivery": "email" }));
    assert_eq!(fixture.server().state().emails, ["pat@example.com"]);

    let text = fixture.run(&["server", "members", "add", INVITED]);
    let text = text.text();
    assert_eq!(
        text,
        format!(
            "Invited {INVITED} again; the earlier link no longer works. The invitation email was sent.\n"
        )
    );
    fixture.assert_keeps_secrets(&outcome);
}

#[test]
fn only_print_link_prints_the_invitation_link_and_then_sends_no_email() {
    let fixture = Fixture::seeded();
    let receipt = fixture
        .json(&["server", "members", "add", "alex@example.com", "--admin", "--print-link"])
        .success();
    let link = receipt["invitationUrl"].as_str().expect("the link");
    assert!(link.starts_with(&format!("{}/invitations/", fixture.server().origin())), "{link}");
    assert_eq!(receipt["emailSent"], false);
    assert_eq!(receipt["role"], "administrator");
    assert_eq!(receipt["delivery"], "link");
    let put = fixture.server().requests_to("PUT", "/api/members/").remove(0);
    assert_eq!(put.json(), serde_json::json!({ "delivery": "link", "role": "administrator" }));

    let text = fixture.run(&["server", "members", "add", "jo@example.com", "--print-link"]);
    let link = fixture.server().state().secrets.last().cloned().unwrap();
    assert!(text.text().contains(&format!("No email was sent. Send them this link, which lets whoever holds it join as jo@example.com:\n  {link}")), "{}", text.stdout);
    assert!(fixture.server().state().emails.is_empty());
}

#[test]
fn members_add_dry_run_reads_the_allow_list_and_sends_nothing() {
    let fixture = Fixture::seeded();
    let receipt = fixture.json(&["server", "members", "add", INVITED, "--dry-run"]).success();
    assert_eq!(
        (receipt["status"].as_str(), receipt["outcome"].as_str()),
        (Some("dry-run"), Some("invited-again"))
    );
    assert_eq!(receipt["emailSent"], false);
    let new = fixture
        .json(&[
            "server",
            "members",
            "add",
            "kim@example.com",
            "--admin",
            "--print-link",
            "--dry-run",
        ])
        .success();
    assert_eq!(
        (new["outcome"].as_str(), new["role"].as_str()),
        (Some("added"), Some("administrator"))
    );
    assert!(new["invitationUrl"].is_null());
    let text = fixture.run(&["server", "members", "add", ADMIN, "--dry-run"]);
    assert_eq!(
        text.text(),
        format!(
            "{ADMIN} already has an account; no invitation.\nDry run: nothing was changed or sent.\n"
        )
    );
    let text = fixture.run(&["server", "members", "add", "kim@example.com", "--dry-run"]);
    assert!(text.text().starts_with("Would add kim@example.com to "), "{}", text.stdout);

    assert!(only_read(&fixture), "{:?}", fixture.server().requests());
    assert!(fixture.server().state().emails.is_empty());
    assert!(fixture.server().state().member("kim@example.com").is_none());
}

#[test]
fn an_invitation_email_that_could_not_be_sent_is_reported() {
    let fixture = Fixture::seeded();
    fixture.server().state().faults.email_failure = Some("the mail service refused it".into());
    let outcome = fixture.json(&["server", "members", "add", "pat@example.com"]);
    let receipt = outcome.success();
    assert_eq!(receipt["emailSent"], false);
    assert_eq!(receipt["emailFailure"], "the mail service refused it");
    assert!(
        outcome.stderr.contains("warning: the invitation email to pat@example.com was not sent"),
        "{}",
        outcome.stderr
    );
    let text = fixture.run(&["server", "members", "add", "pat@example.com"]);
    assert!(
        text.text().contains("The invitation email was not sent: the mail service refused it."),
        "{}",
        text.stdout
    );
}

#[test]
fn members_remove_withdraws_an_invitation_or_disables_an_account() {
    let fixture = Fixture::seeded();
    let receipt = fixture.json(&["server", "members", "remove", INVITED]).success();
    assert_matches_output_schema(&["server", "members", "remove"], &receipt);
    assert_eq!(receipt["outcome"], "invitation-withdrawn");
    assert!(fixture.server().state().member(INVITED).is_none());

    let noah = fixture.server().state().log_in(MEMBER);
    let text = fixture.run(&["server", "members", "remove", MEMBER]);
    assert_eq!(
        text.text(),
        format!(
            "Disabled {MEMBER}'s account. Revoked 1 sessions, 1 sign-ins, 0 update credentials, 0 download links, and 1 notification subscriptions; deleted 0 launch reports.\n"
        )
    );
    assert!(!fixture.server().state().accepts(&noah.access));
    assert_eq!(fixture.server().state().member(MEMBER).unwrap().state, "disabled");
}

#[test]
fn members_remove_dry_run_reads_the_allow_list_and_changes_nothing() {
    let fixture = Fixture::seeded();
    let receipt = fixture.json(&["server", "members", "remove", MEMBER, "--dry-run"]).success();
    assert_eq!(
        (receipt["status"].as_str(), receipt["outcome"].as_str()),
        (Some("dry-run"), Some("account-disabled"))
    );
    assert!(receipt["revoked"].is_null());
    let text = fixture.run(&["server", "members", "remove", INVITED, "--dry-run"]);
    assert_eq!(
        text.text(),
        format!("Would withdraw {INVITED}'s invitation.\nDry run: nothing was changed.\n")
    );
    assert!(only_read(&fixture));
    assert_eq!(fixture.server().state().member(MEMBER).unwrap().state, "active");
}

#[test]
fn the_last_administrator_cannot_be_removed() {
    let fixture = Fixture::seeded();
    for dry_run in [&["--dry-run"][..], &[]] {
        let args =
            [&["server", "members", "remove", ADMIN, "--output", "json"][..], dry_run].concat();
        let error = fixture.run(&args).assert_failed(3, "CONFLICT");
        assert_eq!(error["details"]["reason"], "member.last-administrator", "{error}");
    }
    assert_eq!(fixture.server().state().member(ADMIN).unwrap().state, "active");
}

#[test]
fn a_member_who_is_not_an_administrator_may_not_manage_the_allow_list() {
    let fixture = Fixture::seeded();
    fixture.save_login(fixture.server(), MEMBER, true);
    fixture.json(&["server", "members"]).assert_failed(4, "PERMISSION_DENIED");
    fixture
        .json(&["server", "members", "add", "pat@example.com"])
        .assert_failed(4, "PERMISSION_DENIED");
    fixture.json(&["server", "members", "remove", INVITED]).assert_failed(4, "PERMISSION_DENIED");
    assert!(fixture.server().state().member("pat@example.com").is_none());
    assert!(fixture.server().state().member(INVITED).is_some());
}

#[test]
fn addresses_that_are_not_listed_or_not_addresses_are_refused() {
    let fixture = Fixture::seeded();
    fixture
        .json(&["server", "members", "remove", "nobody@example.com"])
        .assert_failed(3, "NOT_FOUND");
    fixture
        .json(&["server", "members", "remove", "nobody@example.com", "--dry-run"])
        .assert_failed(3, "NOT_FOUND");
    let error = fixture
        .json(&["server", "members", "add", "not an address"])
        .assert_failed(2, "INVALID_ARGUMENT");
    assert_eq!(error["details"]["argument"], "email", "{error}");
    assert!(fixture.server().requests_to("PUT", "/api/members/").is_empty());
}

#[test]
fn members_lists_each_addresss_custom_groups() {
    let fixture = Fixture::seeded();
    let page = fixture.json(&["server", "members"]).success();
    let noah = page["items"].as_array().unwrap().iter().find(|item| item["email"] == MEMBER);
    let noah = noah.expect("the member");
    assert_eq!(noah["groups"].as_array().map(Vec::len), Some(1), "{noah}");
    assert_eq!(noah["groups"][0]["name"], FAMILY);
    assert_eq!(noah["groups"][0]["builtIn"], false);
    let text = fixture.run(&["server", "members"]);
    let row = text.text().lines().find(|line| line.contains(MEMBER)).expect("the member's row");
    assert!(row.trim_end().ends_with(FAMILY), "{row}");
}

#[test]
fn members_add_with_groups_places_the_address_in_them_as_it_invites() {
    let fixture = Fixture::seeded();
    let family = fixture.server().state().group_named(FAMILY).unwrap().id.clone();
    let testers = fixture.server().state().add_group("Beta Testers", None);

    let dry = fixture
        .json(&["server", "members", "add", MEMBER, "--group", "beta testers", "--dry-run"])
        .success();
    let names: Vec<&str> = dry["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|group| group["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Beta Testers", FAMILY], "the groups it would have");
    assert!(fixture.server().requests_to("PUT", "/api/members/").is_empty());

    let outcome = fixture.json(&[
        "server",
        "members",
        "add",
        "jo@example.com",
        "--group",
        FAMILY,
        "--group",
        &testers,
    ]);
    let receipt = outcome.success();
    assert_matches_output_schema(&["server", "members", "add"], &receipt);
    let put = fixture.server().requests_to("PUT", "/api/members/").remove(0);
    assert_eq!(
        put.json(),
        serde_json::json!({ "delivery": "email", "groupIds": [family, testers] })
    );
    let names: Vec<&str> = receipt["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|group| group["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Beta Testers", FAMILY]);
    let text = fixture.run(&["server", "members", "add", "kim@example.com", "--group", FAMILY]);
    assert!(text.text().contains("Groups: Family."), "{}", text.stdout);
}

#[test]
fn members_add_refuses_all_members_and_unknown_groups_before_inviting() {
    let fixture = Fixture::seeded();
    for dry_run in [&["--dry-run"][..], &[]] {
        let args = [
            &["server", "members", "add", "jo@example.com", "--group", "All members"][..],
            dry_run,
        ]
        .concat();
        let error = fixture.json(&args).assert_failed(3, "CONFLICT");
        assert_eq!(error["details"]["reason"], "group.built-in", "{error}");
        let args =
            [&["server", "members", "add", "jo@example.com", "--group", "Nobody"][..], dry_run]
                .concat();
        fixture.json(&args).assert_failed(3, "NOT_FOUND");
    }
    assert!(fixture.server().requests_to("PUT", "/api/members/").is_empty());
    assert!(fixture.server().state().emails.is_empty());
}
