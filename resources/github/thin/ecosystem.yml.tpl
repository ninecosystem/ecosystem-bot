# Installed by ecosystem-bot (thin entrypoint); do not edit. Regenerate with
# node ecosystem-bot/tooling/thin.cjs install. Orchestration lives in the pinned
# Bot-owned reusable workflows below; this file keeps only events, permissions
# and project choices. Permissions are granted per job: security-events for the
# reusable CodeQL job, Pages/OIDC only to the deployment job when one exists.
name: {{workflow_name}}
{{run_name}}
on:
{{events}}
permissions: {}
{{concurrency}}
jobs:
  ecosystem:
    permissions:
      actions: read
      contents: read
      security-events: write
    uses: {{bot_workflow}}
    with:
      source-sha: {{source_sha}}
{{probe_input}}{{pages_input}}      consumers: >-
        {{consumers}}
{{pages_job}}
