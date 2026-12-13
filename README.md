# Ludo Online

Ludo for 2–4 players, as an Android app and a website, with online rooms (create a room, friends join with a 6-letter code or an invite link), live voice chat, computer players, and an offline pass-and-play mode. App and website players can be in the same room.

## Install

Copy `LudoOnline.apk` to the phone and open it (allow "install unknown apps" for your file manager or browser when Android asks). Friends install the same APK.

## Play

- **Create room**: you get a code like `K7QX2M`. Tap **Invite friends** to send it on WhatsApp etc.
- **Join with code**: friends type the code. Up to 4 players; the host can add computer players.
- **Mic button**: turns your microphone on or off. **Speaker button**: mutes or unmutes everyone else. A player's avatar glows while they talk.
- **Play offline**: one phone, any mix of people and computer players.

Rules: roll a 6 to bring a token out. A 6, a capture, or reaching home gives another roll. Three 6s in a row loses the turn. Stars and coloured start squares are safe. You need the exact number to reach home.

House rules (version 1.1):

- **Home path lock**: your home path opens only once all 4 of your tokens have been out of the yard at least once **and** you have captured at least one opponent token. Once open it stays open, even if your tokens are captured later. Until then, a token that reaches its home entrance keeps going round the board for another lap. Each player chip shows progress, e.g. `🔒 3/4 out` + `✗ no capture`, and `🔓 home open` once it opens. The home path is dimmed with a padlock on the board.
- **Your choice at the entrance**: once your home path is open, a token passing the entrance asks you **Enter home path** or **Keep going round** (for example, to chase a capture). Computer players and timed-out turns go in, unless going round gets a capture.
- **Dice odds**: so these rules don't drag the game out, the dice are weighted the same way for every player. A 6 is more likely while you have tokens waiting in the yard. Until your first capture, rolls that would capture something are more likely. Over a whole game, a 6 comes up about 19% of the time instead of 16.7%. Simulated games last about as long as classic Ludo: +7% for 2 players, +4% for 4 players. The odds are in `ODDS` in `www/engine.js`; `tools/dicesim.js` measures them.

Everyone in a room needs this version: older copies of the app can't see rooms made by this one.

If a player goes offline or doesn't move for 30 seconds, the computer plays for them until they come back. If the host's phone drops out, the next player becomes host automatically and the game carries on. Closing the app and tapping **Rejoin room** gets you back into the same game.

## Website

**Live at https://nerenkipoojith.github.io/LudoOnline.apk/**

The website is the same game (same rooms, rules and voice chat), so browser players and app players can join the same room.

- **To update the live site** after changing the game: run `build.bat` (if the app changed), then `publish-web.bat`. It rebuilds `docs/`, pushes to GitHub, and copies `docs/` to the `gh-pages` branch, which GitHub Pages serves. The site updates in about a minute.
- `node tools/build-web.js` builds the site into `docs/`: the game, icons, a home-screen manifest, and `download/LudoOnline.apk` for the **Get the app** link.
- **Invite links**: on the website, **Invite friends** shares (or, on a computer, copies) a link like `https://nerenkipoojith.github.io/LudoOnline.apk/?room=K7QX2M`. Opening it shows a **Join room K7QX2M** button. The app's invites include the same link (from `webUrl` in `www/config.js`), so friends can join without installing anything.
- On a computer, **Esc** works like the phone's back button. The page asks before you close the tab in the middle of an online game.
- Phones can add the site to the home screen, where it opens full screen like an app.

## How it works

- The game is HTML/JS in `app/src/main/assets/www/` running in a WebView (`MainActivity.java`).
- Moves travel through a free public MQTT relay (HiveMQ, with EMQX as a backup). There are no accounts and no server for you to run. The relays are shared and public, so anyone who knows a room code could watch that room's moves and names. Don't put private information in player names.
- Voice uses WebRTC: audio goes straight between phones and is encrypted. Only the connection setup goes through the relay.
- On some mobile networks, phones can't connect directly. When that happens, voice shows "voice unavailable" for that player, but the game still works. Adding a TURN server in `www/config.js` fixes it (for example, a free Metered.ca or Cloudflare TURN account).

## Build

Needs Android Studio's JDK and the Android SDK (already on this PC).

```
build.bat
```

This writes `LudoOnline.apk`, signed with the key in `keystore/` (its passwords are in `keystore.properties`). **Back up both.** Android only installs updates signed with the same key. Neither is committed to git.

To try the game in a desktop browser, open `app/src/main/assets/www/index.html`. Add `?as=name` to the URL so two tabs act as different players.

## Tests

`tools/enginetest.js` plays thousands of random games to check the rules. `tools/locktest.js` checks the house rules on the real game screen. `tools/e2e.js` runs two headless Chrome players through a real online room, including voice and host hand-over. `tools/webtest.js` checks the website (a local copy of `docs/`, or the live site if you pass its address): invite link, phone and desktop layouts, APK download. `tools/emu.js` drives the APK on the Android emulator. Run `npm install` in `tools/` first.
