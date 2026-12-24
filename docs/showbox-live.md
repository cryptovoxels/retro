# Showbox live streaming

## where people land

| Intent | Entry point | Why |
| --- | --- | --- |
| Start a show from Go live | Choose Camera and chat or Join in world, even with one parcel | A desktop guest may never have used a 3D world. A phone user may already be comfortable in one. |
| Invite someone on camera | New co-host links use `/live/<pass>?light=1` | A newcomer can check framing, enter a name and go live without moving an avatar. An in-world link is available before publishing. |
| Use an older world invite | `/live/<pass>` still opens the guest or host position inside the parcel | Old invites retain their destination. Editors join as hosts. Signed-in guests keep their account and anonymous visitors get distinct sessions. |
| Broadcast from a screen in the world | Keep the Showbox pane with the world, minimize to return to People | Opening two tools in the right pane obscures controls. A choice like picking a second camera can temporarily take focus in a dialog. |
| Invite an audience | `/play` with `watch=1` and the stage ID | A previous guest may still have a session. A fan link must not reopen broadcast setup or carry a guest pass. Start with navigation and womps closed so the stage is visible. The Voxels logo restores both panes on desktop. Phones keep the world menu. |

Guest passes grant publishing access. Keep them out of screenshots, analytics, chat and public link previews. Reuse an active pass, and only create one after a successful empty lookup. A late lookup cannot replace a newer fan link selection. Posting an invite publicly needs confirmation. Prepare the phone share URL before the tap because native sharing needs a user gesture. Cancel leaves the clipboard alone. A failed clipboard write offers manual copy.

## what the camera does

Standalone loads the broadcast UI without mounting the world client. Keep a single stage beside chat and controls on wide screens and above them on narrow screens. The same stage shows a private camera check, then the broadcast or co-host mix. Resize with CSS to keep the camera alive during rotation. Chat scrolls separately so the mic and Stop stay reachable.

Wait for a valid show before requesting a camera. Reuse the selected preview track for publishing to avoid competing camera requests. Request the microphone when starting. Release capture on Stop and wait for a new preview request or Go live. A stale picker or connection completing after Stop cannot start a feed.

## which sound goes where

| Scenario | What the audience should hear | Why |
| --- | --- | --- |
| Camera | The enabled microphone of each speaker | A speaker monitors other people. Never play their own mic back to them. Attach one player to each remote track. |
| Desktop main screen with shared sound | Independent screen and microphone tracks | Muting a presenter must leave the demo audible. Muting the demo must leave the presenter audible. Muting both should send silence. |
| Main screen without shared sound | Microphone only when enabled | The browser supplies sound only for supported sources selected with audio. Show "screen audio not shared" if absent. Changing this choice requires sharing again. |
| Secondary screen or camera | The original mix | Side feeds publish video only to avoid double audio. Closing a side feed must leave the primary show running. Closing the primary screen must stop its microphone too. |
| Break or standby | Silence across the show | Pause at the source so monitors and late arrivals also get silence. Resume only audio that was enabled before the pause and has not been muted since. |
| A guest leaves while the host continues | The host remains audible | A guest who stops publishing in the world becomes a listener. Their own mic must be released. |

In-world screen sharing uses the original click to open the browser picker before network requests. Standalone is camera and chat. Mobile can watch a shared screen and use a camera. System and tab capture depend on the browser.

## when a show starts slowly

A sender can be live before either listener has a decoded frame. The parcel live flag can arrive before or after media. Reconcile on both events. Retry attachment every two seconds. Allow 15 attempts before forcing another room connection, and keep an existing audio player running while video catches up. In QA a ten-second reset interrupted a viewer waiting for a show to start. A disconnected room still follows the separate reconnect path.

A screen can hang over a street. Keep the spawn point inside the parcel for the listener connection. Portrait fan links include a centered, farther position so both people can fit on a narrow display.

## why Chromium 148 lost both speakers

In the failing room, the first offer included the optional `a=sctp-init` attribute. The answer did not accept it. When the next offer added media without that attribute, Chromium 148 rejected the whole update with "Failed to start SCTP transport". This could leave the room connected with no playable tracks. [The upstream WebRTC fix](https://webrtc.googlesource.com/src/+/108c7a87550c1ba7fd62129b6fcc03fbf632cb65%5E!/) describes the same renegotiation problem.

`showboxRoom()` uses ordinary SCTP on the subscribing side by removing just that optional line from the first and subsequent offers. LiveKit 1.x replaces the initial engine on connect. Install the handler at signal connection and on replacement transports. Leave publishing, other rooms and browser globals alone. When changing LiveKit, repeat the two-guest test and verify the handler still runs before the first offer.

## release checks

1. Verify the invite is active and that no other show is running. Use isolated guest sessions, test media and controlled listeners. Do not announce a QA show to public chat.
2. Open setup as a first-time guest and as a signed-in member. Deny camera access, retry, switch devices, rotate and start the show. Check the chosen camera persists. Verify no mic was published during preview.
3. Open the copied fan URL on another desktop and a phone. Wait for decoded video, a playing audio element and increasing inbound audio energy. Check the listener sees the right stage. A badge or room count alone is insufficient.
4. Exercise each row of the sound table. Measure the mic and screen at each receiver separately. Check packet flow, silence, muted state, duplicate players and playback after resume. Monitor with headphones for echo and distortion.
5. Test a canceled screen picker, a share with no sound, a browser stop while minimized and a late picker after Stop. Check every local device has stopped and both listeners have lost the ended tracks.
6. Test copying, canceled native sharing, blocked clipboard, expired passes and changing quickly between public and co-host links. Inspect drafts without sending them.
7. Repeat on physical iOS Safari and Android Chrome, including the real share sheet, keyboard, Bluetooth route changes, backgrounding and cellular handoff. Browser emulation cannot establish those results.

The focused automated checks are in `test/common/showbox-sharing.test.ts` and `test/common/showbox-audio.test.ts`. The invite controller is in `server/controllers/guest-passes.ts`. The two broadcasting surfaces are `web/account/go-live-broadcast.tsx` and `src/features/showbox.tsx`.
