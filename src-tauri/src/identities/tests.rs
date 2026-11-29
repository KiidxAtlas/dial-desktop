use super::*;
use tempfile::TempDir;

fn test_store() -> (TempDir, Store) {
    let dir = TempDir::new().unwrap();
    let store = Store::new(Some(dir.path().to_path_buf()));
    (dir, store)
}

#[test]
fn create_update_duplicate_and_delete_identity() {
    let (_tmp, store) = test_store();
    let created = store
        .create("Rust Lead", Some("Systems design"), Some("⚡"), Some("#5b8def"))
        .unwrap();
    assert_eq!(created.def.id, "rust-lead");
    assert_eq!(created.def.icon, "⚡");
    assert_eq!(created.def.accent, "#5b8def");

    let updated = store
        .update_meta(
            "rust-lead",
            MetaPatch {
                agents_md: Some("Prefer explicit errors and zero-copy parsing.".into()),
                ..MetaPatch::default()
            },
        )
        .unwrap();
    assert!(updated.agents_md.contains("zero-copy"));

    let list = store.list().unwrap();
    assert_eq!(list.len(), 1);
    assert!(list[0].has_agents_md);

    let copy = store.duplicate("rust-lead").unwrap();
    assert_eq!(copy.def.id, "rust-lead-copy");
    assert!(copy.agents_md.contains("zero-copy"));

    store.delete("rust-lead").unwrap();
    assert_eq!(store.list().unwrap().len(), 1);
}

#[test]
fn files_links_docs_and_rpc_context_round_trip() {
    let (tmp, store) = test_store();
    let created = store.create("Stack Expert", None, None, None).unwrap();
    let id = &created.def.id;

    // Attach a fake PDF and a small markdown file
    let pdf_src = tmp.path().join("architecture.pdf");
    fs::write(&pdf_src, b"%PDF-1.7\nfake pdf bytes").unwrap();
    let pdf = store
        .import_file(id, &pdf_src, Some("Core system diagrams"))
        .unwrap();
    assert_eq!(pdf.kind, "pdf");

    let md = store
        .import_file_bytes(id, "conventions.md", b"# Naming\nUse snake_case.", Some("Style"))
        .unwrap();
    assert_eq!(md.kind, "md");

    // Add a link and save fetched page content
    let link = store
        .add_link(
            id,
            "vuejs.org/guide",
            None,
            Some("Follow Composition API idioms"),
        )
        .unwrap();
    assert_eq!(link.meta.url, "https://vuejs.org/guide");
    store
        .save_link_fetch(
            id,
            &link.meta.id,
            Ok(fetch::FetchedPage {
                title: Some("Vue Guide".into()),
                content: "Use <script setup> for components.".into(),
            }),
        )
        .unwrap();

    // Add two docs, disable one
    let doc1 = store
        .add_doc(id, "Tauri IPC", Some("Desktop"), "Use invoke commands.")
        .unwrap();
    let doc2 = store
        .add_doc(id, "Draft Notes", Some("WIP"), "Should be excluded.")
        .unwrap();
    store
        .update_doc(
            id,
            &doc2.meta.id,
            DocPatch {
                enabled: Some(false),
                ..DocPatch::default()
            },
        )
        .unwrap();

    let rpc = store.build_rpc_context(id).unwrap();
    assert_eq!(rpc.id, "stack-expert");
    assert_eq!(rpc.files.len(), 2);
    assert!(rpc.files[0].excerpt.is_none()); // PDF is read via `read`, not inlined as text
    assert!(rpc.files[1].excerpt.as_deref().unwrap().contains("snake_case"));
    assert_eq!(rpc.links.len(), 1);
    assert_eq!(rpc.links[0].title.as_deref(), Some("Vue Guide"));
    assert!(rpc.links[0].cache_path.is_some());
    assert_eq!(rpc.docs.len(), 1);
    assert_eq!(rpc.docs[0].title, doc1.meta.title);

    let turn = store.turn_sources(id).unwrap();
    let kinds: Vec<(&str, &str, bool)> = turn
        .sources
        .iter()
        .map(|s| (s.kind, s.label.as_str(), s.in_context))
        .collect();
    assert_eq!(
        kinds,
        vec![
            ("file", "architecture.pdf", false),
            ("file", "conventions.md", true),
            ("link", "vuejs.org/guide", true),
            ("doc", "Tauri IPC", true),
        ]
    );
    assert!(turn.sources[0].path.as_deref().unwrap().ends_with(".pdf"));
}

#[test]
fn html_extractor_strips_scripts_styles_and_decodes_entities() {
    let html = r#"
        <html>
          <head><title>Dial &amp; Docs</title><style>body { color: red; }</style></head>
          <body>
            <script>alert("no")</script>
            <h1>Getting Started</h1>
            <p>Use <code>dial rpc</code> &mdash; fast &amp; clean.</p>
            <ul><li>First item</li><li>Second item</li></ul>
          </body>
        </html>
    "#;
    let page = fetch::extract_html(html);
    assert_eq!(page.title.as_deref(), Some("Dial & Docs"));
    assert!(page.content.contains("# Getting Started"));
    assert!(page.content.contains("dial rpc — fast & clean."));
    assert!(page.content.contains("- First item"));
    assert!(!page.content.contains("alert"));
    assert!(!page.content.contains("color: red"));
}

#[test]
fn url_normalizer_accepts_http_https_and_rejects_non_web_schemes() {
    assert_eq!(
        fetch::normalize_url("docs.rs/serde").unwrap(),
        "https://docs.rs/serde"
    );
    assert_eq!(
        fetch::normalize_url("http://localhost:3000/docs").unwrap(),
        "http://localhost:3000/docs"
    );
    assert!(fetch::normalize_url("file:///etc/passwd").is_err());
    assert!(fetch::normalize_url("javascript:alert(1)").is_err());
}
