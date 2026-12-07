import json
import tempfile
import unittest
from pathlib import Path

try:
    import torch  # noqa: F401
    from stable_baselines3 import PPO  # noqa: F401
    HAVE_RL = True
except ImportError:  # the syntax checks still run where PyTorch is not installed
    HAVE_RL = False

from rl.brains import LEGACY_ZIPS, META, REWARDS, TRASH, WEIGHTS, BrainStore, clean_name
from rl.config import load_settings


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class BrainFolderTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from rl.brains import fresh_model

        cls.settings = load_settings()
        cls.model = fresh_model(cls.settings, seed=1)

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = BrainStore(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_save_writes_the_three_files_with_full_metadata(self):
        folder = self.store.save(self.model, "alpha", elo=1012.34, episodes=7, device="xpu", skills=["sword_pvp"], rewards={"hit_landed": 1.0})
        self.assertEqual(sorted(p.name for p in folder.iterdir()), sorted([WEIGHTS, META, REWARDS]))
        meta = json.loads((folder / META).read_text())
        for key in ("model_name", "display_name", "elo", "total_steps", "episodes", "device", "skills", "created_at", "last_updated"):
            self.assertIn(key, meta)
        self.assertEqual((meta["episodes"], meta["device"], meta["skills"]), (7, "xpu", ["sword_pvp"]))
        self.assertEqual(json.loads((folder / REWARDS).read_text()), {"hit_landed": 1.0})
        self.assertEqual([p for p in Path(self.tmp.name).rglob("*.zip")], [])

    def test_weights_load_on_cpu_whatever_device_saved_them(self):
        self.store.save(self.model, "alpha", device="xpu")
        data = self.store.read_weights("alpha")  # map_location="cpu"
        self.assertTrue(all(t.device.type == "cpu" for t in data["policy_state_dict"].values()))

    def test_create_is_fresh_and_never_a_copy(self):
        self.store.save(self.model, "trained")
        self.store.create_fresh("brand_new", self.settings)
        meta = self.store.read_meta("brand_new")
        self.assertEqual(meta["total_steps"], 0)
        a = self.store.read_weights("trained")["policy_state_dict"]
        b = self.store.read_weights("brand_new")["policy_state_dict"]
        key = next(iter(a))
        self.assertFalse(bool((a[key] == b[key]).all()), "a new brain must not share weights with another brain")
        with self.assertRaises(ValueError):
            self.store.create_fresh("brand_new", self.settings)

    def test_rename_duplicate_and_selection(self):
        self.store.save(self.model, "one")
        self.store.select(active="one")
        self.assertEqual(self.store.rename("one", "two"), "two")
        self.assertEqual(self.store.selection()["active"], "two")
        self.assertEqual(self.store.read_meta("two")["model_name"], "two")
        copy = self.store.duplicate("two", "copy")
        self.assertEqual(self.store.names(), ["copy", "two"])
        self.assertEqual(self.store.read_meta(copy)["display_name"], "copy")
        with self.assertRaises(ValueError):
            self.store.rename("two", "copy")

    def test_soft_delete_restore_and_purge(self):
        self.store.save(self.model, "gone")
        tid = self.store.soft_delete("gone")
        self.assertTrue((Path(self.tmp.name) / TRASH / tid / WEIGHTS).is_file())
        self.assertEqual(self.store.names(), [])
        self.assertEqual([t["name"] for t in self.store.trash()], ["gone"])
        self.assertEqual(self.store.restore(tid), "gone")
        tid = self.store.soft_delete("gone")
        self.store.purge_trash(tid)
        self.assertEqual(self.store.trash(), [])

    def test_legacy_zip_is_migrated_and_moved_to_legacy_zips(self):
        zpath = Path(self.tmp.name) / "checkpoint_latest.zip"
        self.model.save(str(zpath))
        (Path(self.tmp.name) / "backup_pre_refactor").mkdir()
        (Path(self.tmp.name) / "backup_pre_refactor" / "old.json").write_text("{}")
        done = self.store.migrate_legacy()
        self.assertEqual(len(done), 1)
        self.assertTrue(self.store.exists("default_brain"))
        self.assertFalse(zpath.exists(), "the zip must leave models/")
        self.assertTrue((Path(self.tmp.name) / TRASH / LEGACY_ZIPS / "checkpoint_latest.zip").is_file())
        self.assertTrue((Path(self.tmp.name) / TRASH / LEGACY_ZIPS / "backup_pre_refactor" / "old.json").is_file())
        self.assertEqual([t for t in self.store.trash()], [], "legacy_zips is not a restorable brain")

    def test_no_starter_brain_is_ever_created(self):
        from rl.brains import ensure_brains

        self.assertFalse(hasattr(BrainStore, "seed_starter"))
        self.assertFalse((Path(__file__).resolve().parents[1] / "starter_brain").exists(), "no starter brain ships with the repo")
        store = ensure_brains({"storage": {"model_dir": "models"}}, root=self.tmp.name)
        self.assertEqual(store.names(), [], "the first start has no brain: training starts from a fresh model")

    def test_shipped_starter_zip_is_never_converted_into_a_brain(self):
        zpath = Path(self.tmp.name) / "checkpoint_starter.zip"
        self.model.save(str(zpath))
        self.store.migrate_legacy()
        self.assertEqual(self.store.names(), [])
        self.assertEqual([p for p in Path(self.tmp.name).glob("*.zip")], [], "the zip leaves models/")

    def test_new_brain_never_reuses_an_existing_folder(self):
        self.store.save(self.model, "default_brain")
        name = self.store.start_new("default_brain")
        self.assertEqual(name, "default_brain-2")
        sel = self.store.selection()
        self.assertEqual((sel["active"], sel.get("new")), ("default_brain-2", True))
        self.assertTrue(self.store.exists("default_brain"), "the trained brain is untouched")

    def test_verify_checks_every_file_and_warns_about_zips_and_skill_drift(self):
        import contextlib
        import io

        from rl.brains import verify_report
        from rl.skills import discover

        self.store.save(self.model, "good", rewards={"hit_landed": 1.0}, skill_modes={"sword_pvp": "frozen", "axe_pvp": "off", "shield_pvp": "active"})
        self.store.freeze_skill("good", "sword_pvp", model=self.model)
        self.store.save(self.model, "broken")  # no rewards snapshot
        (self.store.path("good") / "frozen_skills" / "axe_pvp").mkdir()  # a snapshot folder with no files
        (Path(self.tmp.name) / TRASH).mkdir()
        (Path(self.tmp.name) / TRASH / "stray.zip").write_bytes(b"x")
        settings = Path(self.tmp.name) / "settings.json"
        settings.write_text(json.dumps({"skills": {"modes": {"sword_pvp": "active"}}}))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            bad = verify_report(self.store, settings)
        text = out.getvalue()
        self.assertEqual(bad, 2)
        self.assertIn("broken (rewards_snapshot.json missing", text)
        self.assertIn("frozen skill 'axe_pvp' has no usable snapshot", text)
        self.assertIn("WARN .zip inside models/", text)
        self.assertNotIn("WARN skill modes", text, "the active brain is `broken` here (no skill modes saved)")
        self.store.select(active="good")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            verify_report(self.store, settings)
        self.assertIn("WARN skill modes of 'good' differ", out.getvalue())
        modes = self.store.sync_skills_from_brain("good", discover(), settings)
        self.assertEqual(modes["sword_pvp"], "frozen")
        saved = json.loads(settings.read_text())["skills"]
        self.assertEqual(saved["modes"]["sword_pvp"], "frozen")
        self.assertEqual(saved["modes"]["axe_pvp"], "off")
        self.assertIn("sword_pvp", saved["enabled"])
        self.assertIn("axe_pvp", saved["disabled"])

    def test_local_config_is_created_merged_and_never_destroyed(self):
        import rl.config as cfg

        d = Path(self.tmp.name) / "config"
        d.mkdir()
        (d / "settings.default.json").write_text(json.dumps({"parallel_arenas": 20, "a": {"x": 1, "y": 2}}))
        (d / "rewards.default.json").write_text(json.dumps({"hit_landed": 1}))
        old = cfg.CONFIG_DIR
        cfg.CONFIG_DIR = d
        try:
            cfg.ensure_local_config()
            self.assertEqual(json.loads((d / "settings.json").read_text())["parallel_arenas"], 20)
            (d / "settings.json").write_text(json.dumps({"parallel_arenas": 33, "a": {"x": 9}}))
            cfg.ensure_local_config()
            self.assertEqual(json.loads((d / "settings.json").read_text()), {"parallel_arenas": 33, "a": {"x": 9, "y": 2}})
            (d / "rewards.json").write_text("{ hand edited, broken")
            cfg.ensure_local_config()
            self.assertEqual(json.loads((d / "rewards.json").read_text()), {"hit_landed": 1})
            self.assertEqual(len(list(d.glob("rewards.json.unreadable-*"))), 1, "the broken file is kept, not destroyed")
        finally:
            cfg.CONFIG_DIR = old

    def test_pending_flag_is_cleared_by_the_first_save_so_a_deleted_brain_is_not_recreated(self):
        self.store.mark_pending("fresh-1")
        self.assertTrue(self.store.selection().get("new"))
        self.store.save(self.model, "fresh-1")
        raw = json.loads((Path(self.tmp.name) / ".active.json").read_text())
        self.assertEqual(raw["active"], "fresh-1")
        self.assertNotIn("new", raw)
        self.store.soft_delete("fresh-1")
        self.assertFalse(self.store.selection().get("new"))

    def test_clean_name(self):
        self.assertEqual(clean_name("../evil name"), "evil-name")
        self.assertNotIn(clean_name("trash_backups"), ("trash_backups",))


if __name__ == "__main__":
    unittest.main()


class BrainNames(unittest.TestCase):
    def test_windows_device_names_and_trailing_dots_are_not_brain_names(self):
        from rl.brains import valid_name
        for bad in ("CON", "nul", "com1", "LPT9.txt", "aux.log", "brain.", "..", "", None, "a/b", "../x", "x" * 65):
            self.assertFalse(valid_name(bad), repr(bad))
        for ok in ("console", "my_bot", "a.b", "com10", "cat-2", "default_brain"):
            self.assertTrue(valid_name(ok), ok)
