//! `pkg server login`, `logout`, which server a command uses, and what `pkg context show` says about
//! it: against the fake server, through the fake browser, with logins in the fixture.

use std::ffi::OsStr;

use serde_json::Value;

use crate::fake_server::{FakeServer, SignIn, Tokens};
use crate::server_fixture::{ADMIN, TEAM};
use crate::support::{Fixture, assert_matches_output_schema};

/// A machine that has not logged in, and a server whose administrator signs in in the browser.
fn not_logged_in() -> Fixture {
    let fixture = Fixture::new();
    let mut state = fixture.server().state();
    state.add_member(ADMIN, "administrator", "active");
    state.sign_in_as = ADMIN.into();
    drop(state);
    fixture
}

fn login(fixture: &Fixture, output: &[&str]) -> crate::support::Outcome {
    let origin = fixture.server().origin().to_string();
    fixture.run(&[&["server", "login", origin.as_str()][..], output].concat())
}

#[test]
fn login_signs_in_through_the_browser_and_makes_the_server_the_default() {
    let fixture = not_logged_in();
    let origin = fixture.server().origin().to_string();
    let outcome = login(&fixture, &[]);
    let text = outcome.text();
    let host = origin.trim_start_matches("http://");
    assert!(
        text.starts_with(&format!("Logged in to {host} as {ADMIN} (administrator).")),
        "{text}"
    );
    assert!(text.contains(&format!("{origin} is now the default server")), "{text}");
    assert!(outcome.stderr.contains("Opening the server's sign-in page"), "{}", outcome.stderr);
    fixture.assert_keeps_secrets(&outcome);

    let opened = fixture.opened();
    assert_eq!(opened.len(), 1, "{opened:?}");
    assert!(opened[0].starts_with(&format!("{origin}/api/auth/oauth2/authorize?")), "{opened:?}");
    assert!(outcome.stderr.contains(&opened[0]), "the address is on stderr in case nothing opens");
    let saved = fixture.saved_tokens(&origin).expect("a saved login");
    assert!(fixture.server().state().accepts(saved["refreshToken"].as_str().unwrap()));
    let connections = fixture.servers_json().expect("servers.json");
    assert_eq!(connections["default"], origin.as_str());
    assert_eq!(connections["connections"][0]["email"], ADMIN);
    let written = std::fs::read_to_string(fixture.servers_json_path()).unwrap();
    for secret in fixture.server().state().secrets.clone() {
        assert!(!written.contains(&secret), "servers.json holds a credential");
    }

    let fixture = not_logged_in();
    let outcome = login(&fixture, &["--output", "json"]);
    let receipt = outcome.success();
    assert_eq!(receipt["status"], "completed");
    assert_eq!(receipt["server"], fixture.server().origin());
    assert_eq!(receipt["account"]["email"], ADMIN);
    assert_eq!(receipt["default"], true);
    assert_eq!(receipt["browser"], fixture.path("tools/browser").display().to_string());
    assert_matches_output_schema(&["server", "login"], &receipt);
    fixture.assert_keeps_secrets(&outcome);
}

#[test]
fn login_dry_run_checks_the_server_without_opening_a_browser_or_saving_anything() {
    let fixture = not_logged_in();
    let before = fixture.snapshot();
    let outcome = login(&fixture, &["--dry-run"]);
    let text = outcome.text();
    let host = fixture.server().origin().trim_start_matches("http://");
    assert!(text.starts_with(&format!("Would open {host}'s sign-in page")), "{text}");
    assert!(text.contains("Dry run: nothing was opened or saved."), "{text}");
    let receipt = login(&fixture, &["--dry-run", "--output", "json"]).success();
    assert_eq!(receipt["status"], "dry-run");
    assert!(receipt["account"].is_null());
    assert_eq!(receipt["server"], fixture.server().origin());
    assert_matches_output_schema(&["server", "login"], &receipt);

    assert!(fixture.opened().is_empty(), "the browser opened");
    assert_eq!(fixture.snapshot(), before, "the dry run wrote to the home directory");
    assert!(!fixture.path("credentials").exists(), "the dry run saved a login");
    let requests = fixture.server().requests();
    assert!(requests.iter().all(|request| request.is("GET", "/api/server")), "{requests:?}");
}

#[test]
fn login_refuses_an_answer_to_another_sign_in_or_from_another_issuer() {
    for (sign_in, words) in
        [(SignIn::OtherState, "another sign-in"), (SignIn::OtherIssuer, "did not come from")]
    {
        let fixture = not_logged_in();
        fixture.server().state().faults.sign_in = sign_in;
        let outcome = login(&fixture, &["--output", "json"]);
        let error = outcome.assert_failed(4, "UNAUTHENTICATED");
        assert!(error["message"].as_str().unwrap().contains(words), "{error}");
        assert!(fixture.server().requests_to("POST", "/api/auth/oauth2/token").is_empty());
        assert!(fixture.servers_json().is_none(), "{sign_in:?} saved a connection");
        assert!(fixture.saved_tokens(fixture.server().origin()).is_none());
        fixture.assert_keeps_secrets(&outcome);
    }
}

/// Marks the seeded login's access token as expired where pkg keeps it, and returns its tokens.
fn expire_saved_login(fixture: &Fixture) -> Tokens {
    let origin = fixture.server().origin();
    let saved = fixture.saved_tokens(origin).unwrap();
    let tokens = Tokens {
        access: saved["accessToken"].as_str().unwrap().into(),
        refresh: saved["refreshToken"].as_str().unwrap().into(),
    };
    fixture.save_tokens(origin, &tokens, 0);
    tokens
}

#[test]
fn an_expired_login_is_refreshed_before_it_is_used() {
    let fixture = Fixture::seeded();
    let origin = fixture.server().origin().to_string();
    let old = expire_saved_login(&fixture);
    fixture.server().state().expire(&old.access);
    let outcome = fixture.json(&["server", "list"]);
    outcome.success();
    fixture.assert_keeps_secrets(&outcome);
    let saved = fixture.saved_tokens(&origin).unwrap();
    assert_ne!(saved["accessToken"], old.access.as_str());
    let listed = fixture.server().requests_to("GET", "/api/apps").remove(0);
    assert_eq!(listed.bearer(), saved["accessToken"].as_str());
}

#[test]
fn a_login_the_server_no_longer_accepts_is_unauthenticated() {
    let fixture = Fixture::seeded();
    let origin = fixture.server().origin().to_string();
    expire_saved_login(&fixture);
    fixture.server().state().faults.refuse_refresh = true;
    let outcome = fixture.json(&["server", "list"]);
    let error = outcome.assert_failed(4, "UNAUTHENTICATED");
    assert!(
        error["suggestions"].to_string().contains(&format!("pkg server login {origin}")),
        "{error}"
    );
    fixture.assert_keeps_secrets(&outcome);
}

#[test]
fn logout_revokes_the_login_and_forgets_the_server() {
    let fixture = Fixture::seeded();
    let origin = fixture.server().origin().to_string();
    let refresh = fixture.saved_tokens(&origin).unwrap()["refreshToken"].clone();
    let outcome = fixture.run(&["server", "logout"]);
    assert!(outcome.text().contains("The server revoked the login."), "{}", outcome.stdout);
    fixture.assert_keeps_secrets(&outcome);
    let revoked = fixture.server().requests_to("POST", "/api/auth/oauth2/revoke").remove(0).form();
    assert_eq!(revoked["token"], refresh.as_str().unwrap());
    assert_eq!(revoked["token_type_hint"], "refresh_token");
    assert!(!fixture.server().state().accepts(refresh.as_str().unwrap()));
    assert!(fixture.saved_tokens(&origin).is_none());
    let connections = fixture.servers_json().unwrap();
    assert!(connections["default"].is_null(), "{connections}");
    assert_eq!(connections["connections"], Value::Array(Vec::new()));

    let fixture = Fixture::seeded();
    let receipt = fixture.json(&["server", "logout"]).success();
    assert_eq!(receipt["revocation"], "revoked");
    assert_eq!(receipt["secretDeleted"], true);
    assert_eq!(receipt["connectionRemoved"], true);
    assert_matches_output_schema(&["server", "logout"], &receipt);
    let error = fixture.json(&["server", "list"]).assert_failed(3, "PRECONDITION_FAILED");
    assert!(error["suggestions"].to_string().contains("server login"), "{error}");
}

#[test]
fn logout_forgets_the_login_even_when_the_server_cannot_confirm_the_revocation() {
    for refuse in [false, true] {
        let fixture = Fixture::seeded();
        let origin = fixture.server().origin().to_string();
        if refuse {
            fixture.server().state().faults.refuse_revocation = true;
        } else {
            fixture.server().state().faults.down = true;
        }
        let outcome = fixture.json(&["server", "logout"]);
        let receipt = outcome.success();
        assert_eq!(receipt["revocation"], "unconfirmed", "{receipt}");
        assert!(receipt["revocationProblem"].is_string(), "{receipt}");
        assert!(outcome.stderr.contains("did not confirm"), "{}", outcome.stderr);
        assert!(fixture.saved_tokens(&origin).is_none());
        assert!(fixture.servers_json().unwrap()["default"].is_null());
        fixture.assert_keeps_secrets(&outcome);
    }
    let fixture = Fixture::seeded();
    fixture.server().state().faults.down = true;
    let text = fixture.run(&["server", "logout"]);
    assert!(
        text.text().contains("The server did not confirm it revoked the login"),
        "{}",
        text.stdout
    );
}

#[test]
fn logout_dry_run_revokes_and_deletes_nothing() {
    let fixture = Fixture::seeded();
    let origin = fixture.server().origin().to_string();
    let before = fixture.snapshot();
    let receipt = fixture.json(&["server", "logout", "--dry-run"]).success();
    assert_eq!(receipt["status"], "dry-run");
    assert_eq!(receipt["revocation"], "not-attempted");
    let text = fixture.run(&["server", "logout", "--dry-run"]);
    assert!(text.text().contains("Dry run: nothing was revoked or deleted."), "{}", text.stdout);
    assert_eq!(fixture.snapshot(), before);
    assert!(fixture.saved_tokens(&origin).is_some());
    assert!(fixture.server().requests_to("POST", "/api/auth/oauth2/revoke").is_empty());
}

/// A second server the seeded machine is also logged in to, without making it the default.
fn other_server(fixture: &Fixture) -> FakeServer {
    let other = FakeServer::start();
    {
        let mut state = other.state();
        state.add_member(ADMIN, "administrator", "active");
        let app = state.add_app(TEAM, "com.example.workshop", "Workshop");
        state.add_release(&app, "1.0", "1");
    }
    fixture.save_login(&other, ADMIN, false);
    other
}

#[test]
fn server_and_pkg_server_url_choose_a_server_for_one_command_and_never_the_default() {
    let fixture = Fixture::seeded();
    let other = other_server(&fixture);
    let saved = std::fs::read(fixture.servers_json_path()).unwrap();
    let names = |listing: &Value| -> Vec<String> {
        listing["items"].as_array().unwrap().iter().map(|app| app["name"].to_string()).collect()
    };

    let flagged = fixture.json(&["server", "list", "--server", other.origin()]).success();
    assert_eq!(flagged["server"], other.origin());
    assert_eq!(names(&flagged), ["\"Workshop\""]);
    let variable = Some(OsStr::new(other.origin()));
    let listed =
        fixture.run_with(&["server", "list", "--output", "json"], &[("PKG_SERVER_URL", variable)]);
    assert_eq!(listed.success()["server"], other.origin());
    assert_eq!(std::fs::read(fixture.servers_json_path()).unwrap(), saved, "the default changed");

    let default = fixture.json(&["server", "list"]).success();
    assert_eq!(default["server"], fixture.server().origin());
    let flag_beats_variable = fixture.run_with(
        &["server", "list", "--server", fixture.server().origin(), "--output", "json"],
        &[("PKG_SERVER_URL", variable)],
    );
    assert_eq!(flag_beats_variable.success()["server"], fixture.server().origin());
    assert_eq!(other.requests_to("GET", "/api/apps").len(), 2);
}

#[test]
fn without_a_chosen_server_commands_say_how_to_choose_one() {
    let fixture = Fixture::new();
    let error = fixture.json(&["server", "list"]).assert_failed(3, "PRECONDITION_FAILED");
    let suggestions = error["suggestions"].to_string();
    assert!(
        suggestions.contains("pkg server login") && suggestions.contains("--server"),
        "{error}"
    );
    let error = fixture
        .json(&["server", "list", "--server", "http://pkg.example.com"])
        .assert_failed(2, "INVALID_ARGUMENT");
    assert!(error["message"].as_str().unwrap().contains("HTTPS"), "{error}");
}

#[test]
fn context_show_reports_the_server_and_whether_a_token_is_set_but_no_credential() {
    let fixture = Fixture::seeded();
    let token = fixture.server().state().automation_token(None);
    let outcome = fixture.run_with(
        &["context", "show", "--output", "json"],
        &[("PKG_SERVER_TOKEN", Some(OsStr::new(&token)))],
    );
    let context = outcome.success();
    let server = &context["server"];
    assert_eq!(server["selected"], fixture.server().origin());
    assert_eq!(server["selectedBy"], "login");
    assert_eq!(server["tokenSet"], true);
    assert_eq!(server["connections"][0]["email"], ADMIN);
    assert!(server["credentialStore"].as_str().unwrap().contains("test credential store"));
    assert_matches_output_schema(&["context", "show"], &context);
    fixture.assert_keeps_secrets(&outcome);

    let variable = Some(OsStr::new("https://pkg.example.com/"));
    let text = fixture.run_with(
        &["context", "show"],
        &[("PKG_SERVER_TOKEN", Some(OsStr::new(&token))), ("PKG_SERVER_URL", variable)],
    );
    assert!(text.text().contains("https://pkg.example.com"), "{}", text.stdout);
    fixture.assert_keeps_secrets(&text);
    let context = fixture
        .run_with(&["context", "show", "--output", "json"], &[("PKG_SERVER_URL", variable)])
        .success();
    assert_eq!(context["server"]["selectedBy"], "environment");
    assert_eq!(context["server"]["tokenSet"], false);
    assert!(fixture.server().requests().is_empty(), "context show reached the server");
}

#[test]
fn logout_without_a_login_is_not_found() {
    let fixture = Fixture::new();
    let origin = fixture.server().origin().to_string();
    let error =
        fixture.json(&["server", "logout", "--server", &origin]).assert_failed(3, "NOT_FOUND");
    assert_eq!(error["details"]["server"], origin.as_str(), "{error}");
    assert!(fixture.server().requests().is_empty());
}

#[test]
fn a_server_this_machine_has_no_login_for_is_unauthenticated() {
    let fixture = Fixture::seeded();
    let other = FakeServer::start();
    let error = fixture
        .json(&["server", "list", "--server", other.origin()])
        .assert_failed(4, "UNAUTHENTICATED");
    let suggestions = error["suggestions"].to_string();
    assert!(suggestions.contains(&format!("pkg server login {}", other.origin())), "{error}");
    assert!(suggestions.contains("PKG_SERVER_TOKEN"), "{error}");
    assert!(other.requests().is_empty(), "pkg sent another server's login");
}

#[test]
fn without_a_usable_credential_store_login_fails_and_suggests_an_automation_credential() {
    let fixture = not_logged_in();
    let unusable = fixture.path("not-a-directory");
    std::fs::write(&unusable, "").unwrap();
    let origin = fixture.server().origin().to_string();
    for dry_run in [&["--dry-run"][..], &[]] {
        let args =
            [&["server", "login", origin.as_str(), "--output", "json"][..], dry_run].concat();
        let outcome =
            fixture.run_with(&args, &[("PKG_SERVER_TEST_CREDENTIALS", Some(unusable.as_os_str()))]);
        let error = outcome.assert_failed(3, "PRECONDITION_FAILED");
        assert!(error["suggestions"].to_string().contains("PKG_SERVER_TOKEN"), "{error}");
    }
    assert!(fixture.opened().is_empty());
    assert!(fixture.servers_json().is_none());
}
