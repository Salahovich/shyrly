# Signing with SignPath

Releases are not signed until SignPath Foundation has accepted Shyrly. After that:

1. In SignPath, add the predefined trusted build system **GitHub.com** and create a project with the slug `shyrly`.
2. Give it two artifact configurations, `app` and `installer`, with the contents of the two XML files here.
3. Use the signing policies `test-signing` and `release-signing`, and link both to GitHub.com.
4. In this repository, under **Settings, Secrets and variables, Actions**, add the variable `SIGNPATH_ORGANIZATION_ID` and the secret `SIGNPATH_API_TOKEN`.
5. Run the **Release** workflow by hand. It uses the test certificate and publishes nothing.
6. Update what the pages say about unsigned releases: `docs/code-signing.html` and "Run the installer" in `docs/index.html`.

Every release then waits for approval in SignPath twice: once for the app, once for the installer. Each request waits for two and a half hours.
