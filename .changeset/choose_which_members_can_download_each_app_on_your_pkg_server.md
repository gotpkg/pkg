---
default: minor
---

# Choose which members can download each app on your pkg server

A pkg server can now give each app to a different group of people. Every server has the group All members, which always holds everyone you have invited, and you can add your own groups, such as Family or Beta Testers. Each app is available to All members, to the custom groups you choose, or to administrators only; members outside its groups never see the app in pkg, get no notifications about it, cannot install it, and get no in-app updates for it. Administrators always see every app.

Nothing changes when you upgrade: every existing app starts with All members, and so does each new app unless its first `pkg server publish --group <group>` names other groups. pkg itself always stays with All members, and an app left without any group is available to administrators only rather than to everyone. Taking someone out of a group, or a group off an app, applies at once, even to download links they already have; apps already on their iPhone keep working until their profiles expire.

Manage groups on the website under Settings (Groups, Members and each app's page) or from the terminal with `pkg server groups`, `pkg server apps access` and `pkg server members add --group`. See "Choose who can download each app" in the guide to running a pkg server.
