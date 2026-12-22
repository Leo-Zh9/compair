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
        self.ok(f("README.md", "+Try `c05_add_hole`. Use `|| true` with care."))
        self.ok(f("site/scripts/formats.test.mjs", "-old wording\n+new wording", deletions=1))

    def test_changing_the_exam(self):
        for name in ("fixtures/controlled/c05_add_hole/truth.json", "site/scripts/quality-facts.json",
                     ".github/workflows/checks.yml", ".github/agent-guard/guard.py", ".claude/skills/datum-builder/SKILL.md"):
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

    def test_hiding_failures(self):
        self.blocked("silences an error", f("scripts/smoke.sh", "+make test || true"))
        self.blocked("silences an error", f("site/src/a.ts", "+  // @ts-ignore"))
        self.blocked("silences an error", f("workers/geometry/datum_geom/mesh.py", "+    except Exception: pass"))
        self.blocked("silences an error", f("site/src/a.ts", "+} catch (e) {}"))

    def test_hiding_failures_across_lines(self):
        self.blocked("silences an error", f("site/src/a.ts", "+  } catch {\n+  }"))
        self.blocked("silences an error", f("workers/geometry/datum_geom/mesh.py", "+    except Exception:\n+        pass"))
        self.blocked("silences an error", f("services/api/x.go", "+\t_ = err"))
        self.blocked("silences an error", f("scripts/smoke.sh", "+set +e"))
        self.ok(f("site/src/a.ts", "+  } catch (e) {\n+    report(e);\n+  }"))
        self.ok(f("site/src/a.ts", "+  } catch (e) {\n     report(e);\n+  }"))

    def test_gutting_the_commands(self):
        self.blocked("command that CI runs", f("site/package.json", '-    "test": "node --test scripts/*.test.mjs",\n+    "test": "true",', deletions=1))
        self.ok(f("site/package.json", '-    "three": "0.187.0",\n+    "three": "0.187.1",', deletions=1))
        self.blocked("protected file", f("site/tsconfig.json", '+    "strict": false,'))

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
