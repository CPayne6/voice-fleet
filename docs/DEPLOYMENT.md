# Deployment checks and rollback

CI builds the container and starts it with a private PostgreSQL service and disposable Access settings. It waits for health, then checks that unauthenticated requests to the dashboard, demo, jobs API, and approvals API are rejected. A separate job runs the headless Chrome browser and simulated voice checks. Publishing runs only on pushes to main after both jobs pass.

After deployment, check `/health`, confirm unauthenticated protected routes are rejected, and verify the signed-in dashboard and a representative job. Check service logs if a health or access check fails. Never use the CI Access values or database password in production.

To roll back, set `FLEET_TAG` to a previously verified immutable commit SHA and recreate the control service with `docker compose up -d --no-deps control`. Confirm health and access checks again. Keep the database volume intact; restoring a database backup requires a separate recovery decision if a schema change is incompatible with the earlier image.
