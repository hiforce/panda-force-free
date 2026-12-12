---
title: Security and maintenance
---

## Protect your first administrator account

Use a stable HTTPS address for remote access. With a local account, open **Settings → Security center**. Generate an installation recovery code and keep it offline. Make sure a second device can reach the same address before you continue.

1. Open **Sign-in security**. Choose a passkey or enter the setup key manually in an authenticator app.
2. Save all eight single-use backup codes before leaving the screen. Confirm that you saved them, then verify the passkey or enter the six-digit code. Replacing either method replaces the entire set of backup codes.
3. Other sessions sign out after enrollment. Sign in on a second device with your password and second factor. Check the device list and try signing out that device remotely.
4. If you lose your second factor, sign in with your password and one unused backup code. This signs out previous sessions. Enroll a replacement and store the new codes.

### Why did sending a message prompt for my password?

In a verified browser session, creating a full-access conversation, switching permissions or continuing a conversation does not require another password every five minutes. A missing device cookie, a changed browser or a change of configured network region can require verification again. Sensitive settings such as keys still require verification within the last five minutes. Use workspace permissions where sufficient. Enter credentials only in the workbench verification dialog. If you see HTTP 429, pause sign-in attempts for five minutes and check whether multiple devices share a proxy.

### Sign-in alerts and reverse proxies

Configure SMTP under **Members and email** and verify the administrator mailbox. Sign in from a new browser and check both recent security events and the inbox. Similar notices are grouped for five minutes. Failed deliveries are not queued for retry.

Set `PANDA_FORCE_TRUSTED_PROXIES` only to the comma-separated CIDRs of controlled proxies. The edge must replace incoming forwarding headers. Optional `PANDA_FORCE_LOGIN_REGIONS` maps known networks to labels, for example `west,192.0.2.0/24;east,198.51.100.0/24`. Replace these documentation ranges with your own. Without a mapping, region changes are not evaluated. Replicas need synchronized clocks, the same database and the same private account encryption key.

### Recover the installation administrator

Only use this procedure if personal backup codes are unavailable and you have the installation recovery code and administrator password. Open Bash inside the correct application container. Verify the data root and database before proceeding. Run the status command first and confirm `recoveryReady` is true. The example uses the standard Compose paths.

```bash
cd /app
ROOT=/var/lib/panda-force
bun src/server/application/security-operator.ts "$ROOT" status
read -rs -p 'Installation recovery code ' RECOVERY_CODE
printf '%s' "$RECOVERY_CODE" | bun src/server/application/security-operator.ts "$ROOT" recover-login
unset RECOVERY_CODE
```

`recover-login` consumes the installation code, clears the installation administrator’s second factors, revokes their sessions, enables maintenance and pauses spending. The password remains required. The separate `recover` action preserves second factors. Sign in, issue a replacement installation code, enroll again and review access before ending maintenance and resuming spending.

## Access and maintenance

Local accounts distinguish administrators from ordinary members. Administrators can access the host workspace, terminal and shared Codex sessions; ordinary members are restricted to authorized business content. Configure SMTP before verifying an email, inviting members or enabling email password recovery. Members set their own passwords.

The administrator workspace and execution engine still share OS/model privileges. Do not grant administrator access to users who should not hold them. Directory filters and UI permissions do not isolate arbitrary code from the engine's credentials. Independent member coding sandboxes, a credential-hiding enterprise model gateway, member quotas and metered billing are not implemented. See the [feature catalog](https://github.com/hiforce/panda-force-free/blob/main/panda-docs/docs/features.md#security-boundary-and-current-limits) for the current boundary.

For remote access, use HTTPS and authentication. Initial remote/proxied setup additionally requires the installation code printed in private startup logs. Do not expose model sockets or broadly mount host directories.

Never commit credentials, agent settings, work memories, real environment files or logs. Do not publish exploitable details or private prompts in public issues. Use a private reporting route if one has been configured; otherwise request a private contact method without revealing exploit details.

Maintenance is best effort, without an SLA, security-backport schedule or response/fix deadline. A report does not commission paid work. Separately agreed personal services do not restrict the free edition's MIT rights.
