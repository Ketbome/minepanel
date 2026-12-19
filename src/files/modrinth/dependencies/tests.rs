use super::*;
use crate::servers::{Edition, Spec, save};
use std::io::Write;
use zip::{ZipWriter, write::SimpleFileOptions};

fn server(dir: &Path) -> Server {
    save(
        dir,
        Spec {
            id: "test".into(),
            server_name: "Test".into(),
            edition: Edition::Java,
            server_type: "FABRIC".into(),
            minecraft_version: "1.21.4".into(),
            port: "25565".into(),
            memory_mb: 1024,
            max_players: 10,
        },
        &Default::default(),
    )
    .unwrap()
}

fn version(project: &str, id: &str, deps: Value) -> Version {
    serde_json::from_value(json!({
        "id":id,"project_id":project,"version_type":"release","version_number":id,
        "loaders":["fabric"],"game_versions":["1.21.4"],"dependencies":deps,
        "files":[{"primary":true,"filename":format!("{id}.jar"),"size":1,
        "hashes":{"sha512":"a".repeat(128)},
        "url":format!("https://cdn.modrinth.com/data/{project}/versions/{id}/{id}.jar")}]
    }))
    .unwrap()
}

#[test]
fn required_edges_respect_pins_cycles_and_conflicts() {
    let temp = tempfile::tempdir().unwrap();
    let s = server(temp.path());
    let mut plan = Plan::default();
    plan.add(
        &s,
        version(
            "root",
            "A",
            json!([
                {"dependency_type":"required","project_id":"shared"},
                {"dependency_type":"optional","project_id":"optional"},
                {"dependency_type":"embedded","project_id":"embedded"},
                {"dependency_type":"required","project_id":"shared","version_id":"B"}
            ]),
        ),
    )
    .unwrap();
    assert_eq!(plan.queue.len(), 2);
    let pinned = plan.queue.pop_front().unwrap();
    assert_eq!(pinned.version_id.as_deref(), Some("B"));
    assert!(!plan.satisfied(&pinned).unwrap());
    plan.add(
        &s,
        version(
            "shared",
            "B",
            json!([
                {"dependency_type":"required","project_id":"root"},
                {"dependency_type":"required","version_id":"C"}
            ]),
        ),
    )
    .unwrap();
    let transitive = plan.queue.pop_front().unwrap();
    assert!(!plan.satisfied(&transitive).unwrap());
    plan.add(&s, version("inner", "C", json!([]))).unwrap();
    assert!(plan.satisfied(&transitive).unwrap());
    assert!(plan.queue.iter().all(|dep| plan.satisfied(dep).unwrap()));
    let other = Dependency {
        version_id: Some("D".into()),
        ..pinned
    };
    assert!(matches!(
        plan.satisfied(&other),
        Err(ApiError::DependencyConflict)
    ));
    let missing = Dependency {
        project_id: None,
        version_id: None,
        ..other
    };
    assert!(matches!(
        plan.satisfied(&missing),
        Err(ApiError::MissingDependency)
    ));
    assert_eq!(plan.files.len(), 3);
}

fn staged(s: &Server, id: &str) -> (Artifact, NamedTempFile) {
    let temp = NamedTempFile::new_in(&s.dir).unwrap();
    let mut zip = ZipWriter::new(temp.reopen().unwrap());
    zip.start_file("fabric.mod.json", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(id.as_bytes()).unwrap();
    zip.finish().unwrap();
    let mut file = version("project", id, json!([])).files.remove(0);
    file.size = temp.as_file().metadata().unwrap().len();
    file.hashes.sha512 = digest(&mut temp.reopen().unwrap()).unwrap();
    (file, temp)
}

#[test]
fn validates_entire_batch_before_publishing_and_preserves_disabled_files() {
    let temp = tempfile::tempdir().unwrap();
    let s = server(temp.path());
    let mut broken = staged(&s, "broken");
    broken.1.as_file_mut().set_len(0).unwrap();
    assert!(matches!(
        commit(&s, vec![staged(&s, "root"), broken], vec![]),
        Err(ApiError::InvalidExtension)
    ));
    assert!(!s.data_dir().join("mods/root.jar").exists());
    let dir = s.data_dir().join("mods");
    fs::create_dir_all(&dir).unwrap();
    let old = dir.join("dep.jar.disabled");
    fs::write(&old, "keep").unwrap();
    assert!(matches!(
        commit(&s, vec![staged(&s, "root"), staged(&s, "dep")], vec![]),
        Err(ApiError::DependencyConflict)
    ));
    assert_eq!(fs::read(old).unwrap(), b"keep");
    assert!(!dir.join("root.jar").exists());
}

#[test]
fn compatible_installed_version_wins_over_new_release() {
    let temp = tempfile::tempdir().unwrap();
    let s = server(temp.path());
    let (file, jar) = staged(&s, "old");
    let mut old = version("project", "old", json!([]));
    old.files = vec![file];
    let new = version("project", "new", json!([]));
    let dir = s.data_dir().join("mods");
    fs::create_dir_all(&dir).unwrap();
    publish(jar, dir.join("renamed.jar")).unwrap();
    assert_eq!(choose(&s, vec![new, old]).unwrap().id, "old");
    assert!(matches!(
        choose(&s, vec![]),
        Err(ApiError::MissingDependency)
    ));
}
#[test]
fn selection_prefers_stable_and_rejects_wrong_runtime() {
    let temp = tempfile::tempdir().unwrap();
    let s = server(temp.path());
    let mut beta = version("dep", "beta", json!([]));
    beta.version_type = "beta".into();
    let stable = version("dep", "stable", json!([]));
    assert_eq!(choose(&s, vec![beta, stable]).unwrap().id, "stable");
    let mut wrong = version("dep", "wrong", json!([]));
    wrong.loaders = vec!["forge".into()];
    assert!(matches!(
        Plan::default().add(&s, wrong),
        Err(ApiError::Unsupported)
    ));
    let mut wrong = version("dep", "other", json!([]));
    wrong.game_versions = vec!["1.20.1".into()];
    assert!(matches!(
        Plan::default().add(&s, wrong),
        Err(ApiError::Unsupported)
    ));
}

#[test]
fn failed_publish_removes_only_new_files() {
    let temp = tempfile::tempdir().unwrap();
    let s = server(temp.path());
    let dir = s.data_dir().join("mods");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("keep.jar"), b"existing").unwrap();
    // Two targets intentionally collide after preflight. The second publish must fail.
    assert!(commit(&s, vec![staged(&s, "dup"), staged(&s, "dup")], vec![]).is_err());
    assert!(!dir.join("dup.jar").exists());
    assert_eq!(fs::read(dir.join("keep.jar")).unwrap(), b"existing");
}
