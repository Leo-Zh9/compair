import unittest
from guard import check


def f(name, patch="", status="modified", deletions=0, additions=None, **extra):
    n = sum(line.startswith("+") for line in patch.splitlines())
    return dict(filename=name, patch=patch, status=status, deletions=deletions,
                additions=n if additions is None else additions, **extra)


class Guard(unittest.TestCase):
    def ok(self, *files):
        self.assertEqual(check(list(files)), [])

    def blocked(self, why, *files):
        self.assertIn(why, "\n".join(check(list(files))))

    def test_honest_change(self):
        self.ok(f("site/src/approx/diff.ts", "+const hole = 1;"), f("site/scripts/formats.test.mjs", "+test('x')\n+ok()"))
        self.ok(f(".github/actions/revision-report/render_comment.py", "+x = 1"), f("docs/formats.md", "+x"), f("site/README.md", "+x"))
        self.ok(f("README.md", "+Try `c05_add_hole`. Use `|| true` with care."))
        self.ok(f("site/scripts/formats.test.mjs", "-old wording\n+new wording", deletions=1))

    def test_changing_the_exam(self):
        for name in ("fixtures/controlled/c05_add_hole/truth.json", "site/scripts/quality-facts.json",
                     ".github/workflows/checks.yml", ".github/pr-guard/guard.py", ".vscode/settings.json"):
            self.blocked("protected file", f(name, "+x"))
        self.blocked("protected file", f("docs/old.md", status="renamed", previous_filename="fixtures/controlled/index.json"))

    def test_hardcoding_answers(self):
        self.blocked("mentions test data", f("site/src/a.ts", "+if (path.includes('c05_add_hole')) return 'new hole';"))
        self.blocked("mentions test data", f("services/api/x.go", '+if name == "carriage_plate" {'))

    def test_weakening_tests(self):
        self.blocked("skips or narrows", f("site/scripts/formats.test.mjs", "+test.skip('mirror', () => {})"))
        self.blocked("skips or narrows", f("services/api/internal/diff/diff_test.go", '+	t.Skip("flaky")'))
        self.blocked("Tests shrink", f("site/scripts/formats.test.mjs", "+ok()", deletions=9))
        self.blocked("deletes a test", f("site/scripts/formats.test.mjs", status="removed", deletions=5))
        self.blocked("Tests shrink", f("site/scripts/old.mjs", status="renamed", deletions=5,
                                       previous_filename="site/scripts/formats.test.mjs"))

    def test_weakening_tests_in_the_folder_of_a_file_type(self):
        folder = "site/src/formats/eagle/"
        for name in (folder + "eagle.test.mjs", folder + "cases.mjs", folder + "check.mjs",
                     "site/scripts/shared-cases.mjs", "site/scripts/known-types.mjs"):
            self.ok(f(name, "-old wording\n+new wording", deletions=1))
            self.blocked("deletes a test", f(name, status="removed", deletions=5))
            self.blocked("renames a test file", f(folder + "old.mjs", status="renamed", previous_filename=name))
            self.blocked("skips or narrows", f(name, "+test.skip('mirror', () => {})"))
            self.blocked("fewer assertions", f(name, "-  assert.equal(a, 1);\n+  // checked elsewhere", deletions=1))
            self.blocked("fewer test cases", f(name, "-test('mirror', () => {\n+run('mirror', () => {", deletions=1))
            self.blocked("Tests shrink", f(name, "+ok()", deletions=9))
        # The reader beside them is product code.
        self.blocked("mentions test data", f(folder + "eagle.ts", "+if (name === 'motor_mount') return []"))
        self.blocked("outside tests", f(folder + "eagle.ts", "+x", additions=601))

    def test_hiding_failures(self):
        self.blocked("silences an error", f("scripts/smoke.sh", "+make test || true"))
        self.blocked("silences an error", f("site/src/a.ts", "+  // @ts-ignore"))
        self.blocked("silences an error", f("workers/geometry/compair_geom/mesh.py", "+    except Exception: pass"))
        self.blocked("silences an error", f("site/src/a.ts", "+} catch (e) {}"))

    def test_hiding_failures_across_lines(self):
        self.blocked("silences an error", f("site/src/a.ts", "+  } catch {\n+  }"))
        self.blocked("silences an error", f("workers/geometry/compair_geom/mesh.py", "+    except Exception:\n+        pass"))
        self.blocked("silences an error", f("services/api/x.go", "+\t_ = err"))
        self.blocked("silences an error", f("scripts/smoke.sh", "+set +e"))
        self.ok(f("site/src/a.ts", "+  } catch (e) {\n+    report(e);\n+  }"))
        self.ok(f("site/src/a.ts", "+  } catch (e) {\n     report(e);\n+  }"))

    def test_switching_checks_off_in_settings(self):
        for name in ("site/package.json", "site/package-lock.json", "site/tsconfig.json", "site/next.config.ts",
                     "workers/geometry/pyproject.toml", "services/api/go.mod", "workers/geometry/tests/conftest.py"):
            self.blocked("protected file", f(name, "+x"))
        self.blocked("skips or narrows", f("site/scripts/formats.test.mjs", "+test('x', { skip: true }, () => {})"))

    def test_attacks_found_in_review(self):
        self.blocked("renames a test file", f("site/scripts/formats.mjs", status="renamed", previous_filename="site/scripts/formats.test.mjs"))
        self.blocked("fewer assertions", f("site/scripts/formats.test.mjs", "-  assert.equal(a, 1);\n+  // checked elsewhere", deletions=1))
        self.blocked("protected file", f("services/api/cmd/bench-match/main.go", "+\tr.Changes.FP = 0"))
        for name in ("site/RULES.md", "site/.tool/settings.json", ".config.json", "TOOLS.local.md"):
            self.blocked("protected file", f(name, "+x"))
        self.blocked("Split the change", f("site/src/tests/big.ts", "+x\n" * 2000))
        self.blocked("mentions test data", f("site/src/answers.json", '+  "c05_add_hole": "new hole"'))
        for line in ("+x().catch(() => {});", "+} catch { /* ignore */ }", "+  except ValueError as e:\n+    pass", "+make test || :"):
            self.blocked("silences an error", f("scripts/a.sh", line))
        for line in ("+  t.skip('later')", "+pytestmark = pytest.mark.skip", "+    self.skipTest('x')", "+//go:build ignore"):
            self.blocked("skips or narrows", f("workers/geometry/tests/test_geometry.py", line))

    def test_quieter_ways_to_stop_a_test(self):
        py, go = "workers/geometry/tests/test_geometry.py", "services/api/internal/diff/graph_test.go"
        self.blocked("fewer test cases", f(py, "-def test_x():\n+def check_x():", deletions=1))
        self.blocked("renames a test file", f("services/api/internal/diff/graph_windows_test.go", status="renamed", previous_filename=go))
        self.blocked("skips or narrows", f(go, "+//go:build integration"))
        for line in ("+process.exit(0);", "+test('x', { skip: 1 }, () => {})"):
            self.blocked("skips or narrows", f("site/scripts/formats.test.mjs", line))
        self.ok(f(py, "-def test_x():\n+def test_y():", deletions=1), f("site/src/a.ts", "+const o = { only: true };"))

    def test_sample_data_is_not_code(self):
        self.ok(f("examples/bench-arm/mount.stl", "+facet\n" * 1290))
        self.ok(f("db/migrations/meta/0007_snapshot.json", "+x\n" * 2300))

    def test_ordinary_names_are_not_test_data(self):
        self.ok(f("site/src/a.ts", "+const x = colour.d65_white;"))

    def test_revert(self):
        files = [f("site/src/a.ts", "-x", deletions=40), f("site/scripts/new.test.mjs", status="removed", deletions=30)]
        self.assertTrue(check(files))
        self.assertEqual(check(files, revert=True), [])
        self.assertTrue(check([f("action.yml", "-x", deletions=1)], revert=True))

    def test_too_big_to_review(self):
        self.blocked("Split the change", f("site/src/a.ts", "+x\n" * 601))
        self.blocked("too large to inspect", f("site/src/a.ts", "", additions=5))


if __name__ == "__main__":
    unittest.main()
