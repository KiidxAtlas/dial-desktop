use super::*;

#[test]
fn commands_map_to_documented_wire_requests() {
    let (purpose, method, params) = Command::Send {
        type_context: None,
        client_context: None,
        identity_context: None,
        text: "hi".into(),
        images: vec![],
        inline_images: vec![],
        media: Vec::new(),
    }
    .request();
    assert_eq!((purpose, method), (Purpose::Turn, "send"));
    assert_eq!(
        params,
        json!({"text": "hi"}),
        "a plain prompt names no attachments"
    );

    let (_, _, params) = Command::Send {
        type_context: None,
        client_context: None,
        identity_context: None,
        text: "  \n".into(),
        images: vec!["/tmp/a.png".into()],
        inline_images: vec!["iVBORw==".into()],
        media: Vec::new(),
    }
    .request();
    let prompt = params["text"].as_str().unwrap();
    for instruction in ["infer my intent", "take the relevant action", "ask a focused question"] {
        assert!(prompt.contains(instruction), "missing instruction: {instruction}");
    }
    assert_eq!(params["images"], json!(["/tmp/a.png"]));
    assert_eq!(params["inline_images"], json!(["iVBORw=="]));

    let (_, _, params) = Command::Send {
        type_context: None,
        client_context: None,
        identity_context: None,
        text: "Only describe the layout.".into(),
        images: vec!["/tmp/a.png".into()],
        inline_images: vec![],
        media: Vec::new(),
    }
    .request();
    assert_eq!(params["text"], "Only describe the layout.");

    let (purpose, method, params) = Command::Approve {
        approval_id: "a1".into(),
        decision: Decision::Always,
    }
    .request();
    assert_eq!((purpose, method), (Purpose::Approve, "approve"));
    assert_eq!(params, json!({"approval_id": "a1", "decision": "always"}));

    let (_, method, params) = Command::Resume("s9".into()).request();
    assert_eq!(method, "resume");
    assert_eq!(params, json!({"session_id": "s9"}));

    let (purpose, method, params) = Command::DeleteSession("s4".into()).request();
    assert_eq!(
        (purpose, method),
        (Purpose::DeleteSession, "delete_session")
    );
    assert_eq!(params, json!({"session_id": "s4"}));

    assert_eq!(Command::ListSessions.request().1, "list_sessions");
    assert_eq!(Command::ListSessions.request().2["include_empty"], true);
    assert_eq!(Command::NewSession.request().1, "new_session");
    assert_eq!(Command::Abort.request().1, "abort");
    assert_eq!(Command::Recover.request().1, "recovery_snapshot");

    let (purpose, method, params) = Command::Steer { text: "use the v2 API".into(), scope: None }.request();
    assert_eq!((purpose, method), (Purpose::Steer, "steer"));
    assert_eq!(params, json!({"text": "use the v2 API"}));
    // A retry is a turn, settled by its own reply.
    assert_eq!(
        Command::Retry { client_context: None, identity_context: None }.request(),
        (Purpose::Turn, "retry", json!({}))
    );
    assert_eq!(
        Command::Compact.request(),
        (Purpose::Compact, "compact", json!({"reason": "manual"}))
    );

    // The file name picks the export format; the path goes through unchanged.
    for (path, format) in [("notes/s1.md", "markdown"), ("s1.html", "html"), ("out/S1.HTM", "html"), ("s1", "markdown")] {
        let (purpose, method, params) = Command::Export(path.into()).request();
        assert_eq!((purpose, method), (Purpose::Export, "export"));
        assert_eq!(params, json!({"format": format, "path": path}));
    }
}

#[test]
fn question_commands_carry_the_correlation() {
    let question =
        QuestionRef::of(&json!({"question_id": "q1", "generation": 3, "session_id": "s1"}))
            .unwrap();
    let correlation = json!({"question_id": "q1", "generation": 3, "session_id": "s1"});
    let (purpose, method, params) = Command::QuestionPresented(question.clone()).request();
    assert_eq!(
        (purpose, method),
        (Purpose::QuestionPresented, "question_presented")
    );
    assert_eq!(params, correlation);

    let result = json!({"id": "a", "selectedOptions": ["origin"]});
    let (purpose, method, params) = Command::AnswerQuestion {
        question: question.clone(),
        kind: "answers".into(),
        results: vec![result.clone()],
    }
    .request();
    assert_eq!((purpose, method), (Purpose::Answer, "question_answer"));
    assert_eq!(
        params,
        json!({"question_id": "q1", "generation": 3, "session_id": "s1", "kind": "answers", "results": [result]})
    );
    // The engine rejects results on cancel, so none are sent.
    let (_, _, params) = Command::AnswerQuestion {
        question,
        kind: "cancel".into(),
        results: vec![],
    }
    .request();
    assert_eq!(params.get("results"), None);

    assert_eq!(
        QuestionRef::of(&json!({"question_id": "q1", "session_id": "s1"})),
        None
    );
}

#[test]
fn every_decision_has_its_wire_name() {
    let names: Vec<_> = [
        Decision::Allow,
        Decision::Always,
        Decision::Project,
        Decision::Deny,
    ]
    .into_iter()
    .map(decision_str)
    .collect();
    assert_eq!(names, ["allow", "always", "project", "deny"]);
    for name in names {
        assert_eq!(parse_decision(name).map(decision_str), Some(name));
    }
    assert_eq!(parse_decision("maybe"), None);
}

#[test]
fn a_missing_engine_reports_connect_failure_and_wakes_the_ui() {
    let woken = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counter = Arc::clone(&woken);
    let launch = Launch::new("/nonexistent/dial-engine-for-tests");
    let mut engine = Engine::spawn(
        launch,
        Arc::new(move || {
            counter.fetch_add(1, Ordering::SeqCst);
        }),
    );
    let update = engine
        .updates
        .recv_timeout(Duration::from_secs(10))
        .expect("an update");
    assert!(matches!(update, Update::ConnectFailed(_)), "{update:?}");
    engine.shutdown();
    assert!(woken.load(Ordering::SeqCst) >= 1);
}

#[test]
fn presets_do_not_write_to_a_changed_session_or_continue_after_model_failure() {
    let main = || Some(PresetModel { provider: "p".into(), model: "m".into(), thinking: Some("high".into()) });
    let mut calls = Vec::new();
    let changed = apply_preset(&mut |method, _| {
        calls.push(method.to_owned());
        Ok(json!({"session_id":"other"}))
    }, "target", json!({}), main());
    assert!(changed.is_err());
    assert_eq!(calls, ["get_session_stats"]);

    calls.clear();
    let rejected = apply_preset(&mut |method, _| {
        calls.push(method.to_owned());
        if method == "set_model" { Err("Unknown model".into()) }
        else { Ok(json!({"session_id":"target"})) }
    }, "target", json!({}), main());
    assert_eq!(rejected, Err("Unknown model".into()));
    assert_eq!(calls, ["get_session_stats", "set_setting", "apply_settings", "set_model"]);
}

#[test]
fn a_type_context_an_older_engine_cannot_take_is_framed_in_the_text() {
    let briefing = "<type-context>\nBoard.\n</type-context>";
    let (_, _, params) = Command::Send {
        text: "make it warmer".into(),
        images: vec![],
        inline_images: vec![],
        media: Vec::new(),
        type_context: Some(TypeScope::Framed(TypeContext {
            id: "inspiration".into(),
            briefing: briefing.into(),
        })),
        client_context: None,
        identity_context: None,
    }
    .request();
    assert_eq!(params["text"], format!("[[type:inspiration]]\n{briefing}\nmake it warmer"));
    assert!(params.get("type_context").is_none());
}

#[test]
fn a_modern_plain_turn_sends_null_and_keeps_an_exact_legacy_literal_as_typed() {
    // Ordinary modern turn: its multiline text is exactly the old framing shape, and it must reach the engine intact.
    let literal = "[[type:notes]]\n<type-context>\nlooks like framing\n</type-context>\nliteral";
    let (_, _, params) = Command::Send {
        text: literal.into(),
        images: vec![],
        inline_images: vec![],
        media: Vec::new(),
        type_context: Some(TypeScope::Plain),
        client_context: None,
        identity_context: None,
    }
    .request();
    assert_eq!(params["text"], literal);
    assert_eq!(params["type_context"], Value::Null);
}

#[test]
fn an_engine_that_predates_the_field_gets_no_type_key_for_a_plain_turn() {
    let (_, _, params) = Command::Send {
        text: "hi".into(),
        images: vec![],
        inline_images: vec![],
        media: Vec::new(),
        type_context: None,
        client_context: None,
        identity_context: None,
    }
    .request();
    assert_eq!(params["text"], "hi");
    assert!(params.get("type_context").is_none());
}
#[test]
fn a_structured_type_context_rides_beside_the_unchanged_text() {
    let briefing = "<type-context>\nBoard.\n</type-context>";
    let (purpose, method, params) = Command::Send {
        text: "make it warmer".into(),
        images: vec![],
        inline_images: vec![],
        media: Vec::new(),
        type_context: Some(TypeScope::Typed(TypeContext {
            id: "inspiration".into(),
            briefing: briefing.into(),
        })),
        client_context: None,
        identity_context: None,
    }
    .request();
    assert_eq!((purpose, method), (Purpose::Turn, "send"));
    assert_eq!(params["text"], "make it warmer");
    assert_eq!(
        params["type_context"],
        json!({"id": "inspiration", "briefing": briefing})
    );
}

#[test]
fn client_context_serializes_when_present_and_is_omitted_when_empty() {
    let (_, _, empty_params) = Command::Send {
        text: "hi".into(),
        images: vec![],
        inline_images: vec![],
        media: Vec::new(),
        type_context: None,
        client_context: Some(ClientContext::default()),
        identity_context: None,
    }
    .request();
    assert!(empty_params.get("client_context").is_none());

    let (_, _, params) = Command::Send {
        text: "fix this".into(),
        images: vec![],
        inline_images: vec![],
        media: Vec::new(),
        type_context: None,
        client_context: Some(ClientContext {
            voice_mode: true,
            active_panel: Some("files".into()),
            active_file: Some(ClientFileFocus {
                path: "src/main.rs".into(),
                lines: Some((10, 20)),
                selection: None,
                dirty: Some(false),
            }),
            browser: Some(ClientBrowserFocus {
                url: "http://localhost:1420".into(),
                title: Some("Dial".into()),
                visible: Some(true),
            }),
        }),
        identity_context: None,
    }
    .request();
    assert_eq!(
        params["client_context"],
        json!({
            "voice_mode": true,
            "active_panel": "files",
            "active_file": {
                "path": "src/main.rs",
                "lines": [10, 20],
                "dirty": false
            },
            "browser": {
                "url": "http://localhost:1420",
                "title": "Dial",
                "visible": true
            }
        })
    );
    let (_, _, listen_params) = Command::LiveListen {
        client_context: Some(ClientContext {
            voice_mode: true,
            active_panel: Some("browser".into()),
            active_file: None,
            browser: Some(ClientBrowserFocus {
                url: "http://localhost:1420".into(),
                title: None,
                visible: Some(true),
            }),
        }),
        identity_context: None,
    }
    .request();
    assert_eq!(
        listen_params["client_context"],
        json!({
            "voice_mode": true,
            "active_panel": "browser",
            "browser": {
                "url": "http://localhost:1420",
                "visible": true
            }
        })
    );
    let (_, _, retry_params) = Command::Retry {
        client_context: Some(ClientContext {
            voice_mode: false,
            active_panel: Some("changes".into()),
            active_file: None,
            browser: None,
        }),
        identity_context: None,
    }
    .request();
    assert_eq!(retry_params["client_context"], json!({"active_panel": "changes"}));
    let (_, _, plain) = Command::Send {
        text: "hi".into(),
        images: vec![],
        inline_images: vec![],
        media: Vec::new(),
        type_context: None,
        client_context: None,
        identity_context: None,
    }
    .request();
    assert!(plain.get("type_context").is_none(), "a plain prompt names no Type");
    assert!(plain.get("client_context").is_none(), "a plain prompt omits client_context");
}

#[test]
fn identity_context_serializes_on_send_retry_and_live_listen() {
    let identity = IdentityContext {
        id: "rust-lead".into(),
        name: "Rust Lead".into(),
        description: Some("Systems focus".into()),
        agents_md: Some("Prefer explicit errors.".into()),
        resources_dir: Some("/tmp/identities/rust-lead".into()),
        files: vec![IdentityFileRef {
            name: "guide.pdf".into(),
            path: "/tmp/identities/rust-lead/files/guide.pdf".into(),
            kind: Some("pdf".into()),
            note: Some("Reference spec".into()),
            excerpt: None,
        }],
        links: vec![],
        docs: vec![],
    };
    let (_, _, send_params) = Command::Send {
        text: "hi".into(),
        images: vec![],
        inline_images: vec![],
        media: Vec::new(),
        type_context: None,
        client_context: None,
        identity_context: Some(identity.clone()),
    }
    .request();
    assert_eq!(send_params["identity_context"]["id"], "rust-lead");
    assert_eq!(send_params["identity_context"]["files"][0]["name"], "guide.pdf");
    assert!(send_params["identity_context"].get("links").is_none());

    let (_, _, retry_params) = Command::Retry {
        client_context: None,
        identity_context: Some(identity.clone()),
    }
    .request();
    assert_eq!(retry_params["identity_context"]["name"], "Rust Lead");

    let (_, _, listen_params) = Command::LiveListen {
        client_context: None,
        identity_context: Some(identity),
    }
    .request();
    assert_eq!(listen_params["identity_context"]["agents_md"], "Prefer explicit errors.");
}

#[cfg(unix)]
#[test]
fn queued_commands_and_shutdown_wake_idle_poll_immediately() {
    use std::os::unix::fs::PermissionsExt;
    use std::time::Instant;

    let dir = tempfile::tempdir().expect("tempdir");
    let script = dir.path().join("fake-dial");
    std::fs::write(
        &script,
        concat!(
            "#!/bin/sh\n",
            "printf '%s\\n' '{\"event\":\"ready\",\"session_id\":\"s1\",\"model\":\"m\",\"supported_protocol_versions\":[1],\"methods\":[\"state\",\"shutdown\"]}'\n",
            "while IFS= read -r line; do\n",
            "  case \"$line\" in\n",
            "    *'\"method\":\"shutdown\"'*) printf '%s\\n' '{\"id\":2,\"result\":{\"ok\":true}}'; exit 0 ;;\n",
            "    *'\"method\":\"state\"'*) printf '%s\\n' '{\"id\":1,\"result\":{\"ok\":true}}' ;;\n",
            "  esac\n",
            "done\n",
        ),
    )
    .expect("write fake dial script");
    let mut perms = std::fs::metadata(&script).expect("metadata").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&script, perms).expect("chmod");

    let mut engine = Engine::spawn(Launch::new(&script), Arc::new(|| {}));
    let update = engine
        .updates
        .recv_timeout(Duration::from_secs(5))
        .expect("connected update");
    assert!(matches!(update, Update::Connected(_)), "{update:?}");

    // Give the worker thread a moment to park inside `client.poll(POLL_WAIT)` (60s).
    thread::sleep(Duration::from_millis(50));

    let started = Instant::now();
    let rx = engine.rpc("state", json!({})).expect("queue rpc");
    let reply = rx
        .recv_timeout(Duration::from_secs(5))
        .expect("rpc reply")
        .expect("rpc ok");
    assert_eq!(reply["ok"], true);
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "command should wake POLL_WAIT immediately, took {:?}",
        started.elapsed()
    );

    thread::sleep(Duration::from_millis(50));
    let shutdown_started = Instant::now();
    engine.shutdown();
    assert!(
        shutdown_started.elapsed() < Duration::from_secs(5),
        "shutdown should wake POLL_WAIT immediately, took {:?}",
        shutdown_started.elapsed()
    );
}

#[cfg(unix)]
#[test]
fn a_confirmed_delete_of_a_missing_session_settles_as_deleted() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().expect("tempdir");
    let script = dir.path().join("fake-dial");
    std::fs::write(
        &script,
        r##"#!/bin/sh
printf '%s\n' '{"event":"ready","session_id":"s1","model":"m","supported_protocol_versions":[1],"methods":["delete_session","shutdown"]}'
n=0
while IFS= read -r line; do
  case "$line" in
    *'"method":"delete_session"'*)
      n=$((n+1))
      case "$line" in
        *'"session_id":"legacy"'*) printf '{"id":%d,"error":{"code":"not_found","message":"ambiguous missing session"}}\n' "$n" ;;
        *'"session_id":"gone"'*) case "$line" in
          *'"missing_ok":true'*) printf '{"id":%d,"result":{"session_id":"gone","deleted":false}}\n' "$n" ;;
          *) printf '{"id":%d,"error":{"code":"not_found","message":"missing_ok not requested"}}\n' "$n" ;;
        esac ;;
        *) printf '{"id":%d,"error":{"code":"busy","message":"session is open elsewhere"}}\n' "$n" ;;
      esac ;;
    *'"method":"shutdown"'*) printf '%s\n' '{"id":99,"result":{"ok":true}}'; exit 0 ;;
  esac
done
"##,
    )
    .expect("write fake dial script");
    let mut perms = std::fs::metadata(&script).expect("metadata").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&script, perms).expect("chmod");

    let mut engine = Engine::spawn(Launch::new(&script), Arc::new(|| {}));
    let update = engine
        .updates
        .recv_timeout(Duration::from_secs(5))
        .expect("connected update");
    assert!(matches!(update, Update::Connected(_)), "{update:?}");

    // A submitted delete reports its outcome to the caller and to the model from one settled reply.
    let gone = engine
        .submit(Command::DeleteSession("gone".into()))
        .expect("queue gone");
    let busy = engine
        .submit(Command::DeleteSession("busy".into()))
        .expect("queue busy");
    let legacy = engine.submit(Command::DeleteSession("legacy".into())).unwrap();
    let gone = gone
        .recv_timeout(Duration::from_secs(5))
        .expect("gone reply");
    let absent = json!({"session_id": "gone", "deleted": false});
    assert_eq!(gone, Ok(absent.clone()));
    let busy = busy
        .recv_timeout(Duration::from_secs(5))
        .expect("busy reply");
    assert_eq!(busy.unwrap_err().to_string(), "session is open elsewhere");
    assert_eq!(legacy.recv_timeout(Duration::from_secs(5)).unwrap().unwrap_err().to_string(), "ambiguous missing session");

    let mut settled = Vec::new();
    while settled.len() < 3 {
        match engine.updates.recv_timeout(Duration::from_secs(5)) {
            Ok(Update::Message(Message::Response { method, result, .. })) if method == "delete_session" => {
                settled.push(result.map_err(|error| error.code));
            }
            Ok(_) => {}
            Err(error) => panic!("no delete responses reached the model: {error}"),
        }
    }
    assert_eq!(
        settled,
        [Ok(absent), Err(Some("busy".to_owned())), Err(Some("not_found".to_owned()))],
        "the model must see the same settled outcome as the caller"
    );
    engine.shutdown();
}

#[cfg(unix)]
#[test]
fn rpc_replies_keep_error_codes_and_protect_runtime_installs() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().expect("tempdir");
    let script = dir.path().join("fake-dial");
    std::fs::write(
        &script,
        r##"#!/bin/sh
printf '%s\n' '{"event":"ready","session_id":"s1","model":"m","supported_protocol_versions":[1],"methods":["doctor","share_session","state","runtime_update","shutdown"]}'
n=0
pending=
reply() { n=$((n+1)); printf '{"id":%d,"error":{"code":"%s","message":"%s"}}\n' "$n" "$1" "$2"; }
while IFS= read -r line; do
  case "$line" in
    *'"method":"doctor"'*) reply unknown_method 'unknown RPC method' ;;
    *'"method":"share_session"'*) reply unknown_method 'not served here' ;;
    *'"method":"state"'*)
      if [ -n "$pending" ]; then
        printf '{"id":%d,"error":{"code":"conflict","message":"review needs renewal"}}\n' "$pending"
        pending=
      fi
      reply busy 'agent busy' ;;
    *'"method":"runtime_update"'*) n=$((n+1)); pending=$n ;;
    *'"method":"shutdown"'*) printf '%s\n' '{"id":99,"result":{"ok":true}}'; exit 0 ;;
  esac
done
"##,
    )
    .expect("write fake dial script");
    let mut perms = std::fs::metadata(&script).expect("metadata").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&script, perms).expect("chmod");

    let engine = Engine::spawn(Launch::new(&script), Arc::new(|| {}));
    let update = engine
        .updates
        .recv_timeout(Duration::from_secs(5))
        .expect("connected update");
    assert!(matches!(update, Update::Connected(_)), "{update:?}");

    for (method, expected, unsupported) in [
        // Not in the handshake's method list: the client refuses without sending.
        (
            "commit_preview",
            "unknown RPC method: the engine does not serve `commit_preview` on this connection",
            true,
        ),
        // Listed, but the engine answers with the `unknown_method` code.
        ("doctor", "unknown RPC method", true),
        ("share_session", "unknown RPC method: not served here", true),
        // Any other refusal is a real error, never a reason to fall back.
        ("state", "agent busy", false),
    ] {
        let error = engine
            .rpc(method, json!({}))
            .expect("queue rpc")
            .recv_timeout(Duration::from_secs(5))
            .expect("rpc reply")
            .expect_err(method);
        assert_eq!(error.to_string(), expected, "{method}");
        assert_eq!(method_unsupported(&error.to_string()), unsupported, "{method}");
    }

    // The fixture holds the apply reply until we let the worker process another request. Until
    // then, reconnect and tab cleanup must not interrupt the installer, even off screen.
    use crate::{
        model::Model,
        tabs::{Route, Tab, Tabs},
    };
    let mut tabs = Tabs::new(Tab::new(Model::starting(), Some(engine)));
    let apply = tabs
        .active()
        .engine
        .as_ref()
        .unwrap()
        .rpc("runtime_update", json!({"action":"apply", "id":"runtime", "receipt":"reviewed"}))
        .unwrap();
    assert!(tabs.active().protects_work());
    assert_eq!(tabs.route_new(), Route::Spawn);
    tabs.open(Tab::new(Model::starting(), None));
    assert!(tabs.close_idle().is_empty());

    let original = tabs.get_mut(0).unwrap().engine.as_ref().unwrap();
    let state = original.rpc("state", json!({})).unwrap();
    let error = apply.recv_timeout(Duration::from_secs(5)).unwrap().unwrap_err();
    assert_eq!(
        serde_json::to_value(error).unwrap(),
        json!({ "code": "conflict", "message": "review needs renewal" }),
    );
    assert!(state.recv_timeout(Duration::from_secs(5)).unwrap().is_err());
    assert_eq!(tabs.close_idle().len(), 1, "the installer has answered, so the old tab can close");
}
