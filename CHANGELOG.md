# Changelog

## Unreleased

- Ready to publish to npm as `pi-roam-alerts` 0.1.0: the package is no longer private and ships only `plugin/`,
  `README.md`, `CHANGELOG.md` and `LICENSE`. Not published yet; README explains installing from npm once it is, and
  switching from the GitHub source.
- Other plugins can send notifications: a server facet registers an `AlertSource` through the exported
  `pi-roam-alerts/contract.server` contract, then sends through `PluginAlerts.send`.
- Each person gets a switch per notification source under Settings → Alerts ("Notifications from other plugins"),
  on by default, kept across restarts and removed with the account.
- Each source may send ten notifications in ten minutes across all people; invalid calls and calls to someone who
  turned the source off do not count. The agent tool's allowance is separate.

## 0.1.0

First release on its own, split from [jan-bures/pi-roam-plugins](https://github.com/jan-bures/pi-roam-plugins)
(`alerts`, at commit `b8b2aee`).

- Named `tboydar.alerts`. It keeps its own devices and settings, so each browser is turned on again, once.
- The page and the alerts are in Traditional Chinese (zh-TW) too. Each device gets the language its page showed last.
