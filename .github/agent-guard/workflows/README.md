These workflows are not active here. GitHub only runs files in `.github/workflows/`, and the agents' credentials cannot write there.

The owner turns them on from a checkout of this repository:

```sh
git mv .github/agent-guard/workflows/*.yml .github/workflows/
git commit -m "Turn on pull request checks" && git push
```

Until then nothing blocks a merge automatically, and the scheduled agents stay off.
