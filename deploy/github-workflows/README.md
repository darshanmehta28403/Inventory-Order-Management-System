# GitHub Actions workflows

These files belong in `.github/workflows/`. They were delivered here because the file bridge used to create this project is not allowed to write inside `.github/`.

Move them once, from the project root:

```powershell
# PowerShell (Windows)
New-Item -ItemType Directory -Force .github\workflows | Out-Null
Move-Item deploy\github-workflows\*.yml .github\workflows\
```

```bash
# Git Bash / macOS / Linux
mkdir -p .github/workflows && mv deploy/github-workflows/*.yml .github/workflows/
```

- `ci.yml`: server unit + integration tests (real MongoDB replica set) and client tests + build on every push/PR
- `deploy-pages.yml`: builds the React app and publishes it to GitHub Pages
