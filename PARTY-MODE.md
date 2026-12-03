# SoloPlay Party Mode

Run several SoloPlay characters **in the same game, leveling together**. One profile is the **leader** (makes the games), the rest are **followers** (join the leader's game). In game they share one script list and fight side by side.

## How a game plays out

1. The host makes the game in the **lowest difficulty any online member still needs** - the host is the `Groups` leader, or whoever is furthest behind (see Host rotation). Everyone else joins it.
2. Everyone invites/accepts into the in-game party. The leader waits (up to `WaitForMembers`) until followers are in game, ready and partied.
3. The leader walks the normal SoloPlay script list. Before each script it asks every follower "do you still need this?"
   - **Both need it** (den, andariel...): the leader runs it, followers stick to the leader and **attack the leader's target**. Afterwards a follower that still needs the quest either just **talks to the NPC** for the reward (den, blood raven, tristram, radament, izual) or runs the script itself with the leader helping.
   - **Only a follower needs it**: that follower runs it, the leader follows and helps.
   - **Only the leader needs it**: the leader runs it, followers follow and help.
4. Everyone waits for each other before the next script. When nobody needs anything else, the leader ends the game.

### Moving as a group (meeting point)
Whoever is running the script - usually the leader, but a follower running its own quest works the same way - is the **runner**. Everyone helping it says so in its party file, so the runner always knows exactly who to wait for.

- **One meeting point.** D2 only lets you have one town portal, so the runner keeps one: it puts it down when it arrives somewhere by waypoint or portal and a helper isn't there. Walking through exits (Durance 3 -> 2 -> 3, Catacombs 2 -> 3 -> 4) doesn't replace it - helpers come through it and walk the rest of the way. A helper in town with no portal to where the runner is now takes the meeting-point portal and walks from there.
- **Planned waits only.** The runner waits (up to `GatherWait` seconds, `BossWait` in boss/quest areas like Den, Catacombs 4, Durance 3, Chaos) when it arrives by waypoint or portal, comes back from town, or walks into a boss area - fighting anything that comes close while it waits. Small catch-up pauses (`MaxWaitSeconds`) only happen right after it finishes a move, never while it's making or taking a portal or going to town.
- **Town trips.** When the runner pops to town in the middle of its script, helpers go to **its portal in the field** and wait there (clearing anything close) - even if they were somewhere else or in town - instead of following it into town and walking back - for up to `PortalHoldMinutes` (10), TownChicken trips included. The runner comes back **through its own portal**, lands next to them, and if anyone is still in town (going back through your own portal closes it) puts a new one down and waits.
- **Battle Orders.** Every regroup, whoever has Battle Orders casts it once everyone is together, and the runner waits until everyone has the buff.
- Followers in the wrong act's town switch to the act the portal leads to - a portal only shows up in the town of the act it opens into.
- The runner keeps its last 4 town portals for its own town trips. If anyone does run out, it takes a party member's portal, the waypoint, or walks back to town instead of quitting the game.

### Host rotation
Whoever is **furthest behind** (difficulty first, then act, then level) makes the games and runs the plan; everyone else joins and helps them catch up. On a tie the leader from `Groups` hosts. So when the leader finishes Normal (kills Baal) and a follower is still in act 3, the follower hosts Normal games until it catches up, and the rest join it.

This also fixes quests that only work in a game made by someone who hasn't done them yet - like **Khalim's Will**, where the Compelling Orb is already broken in a game made by someone who finished it. Turn it off with `HostRotation: false` (the `Groups` leader always hosts).

TCP/IP profiles force it off. D2BotNG Mode is fixed on each profile (`Host TCP/IP` or `Join TCP/IP`), so a joiner cannot take a turn making the game. See **TCP/IP / offline** below.

### Taxi
A follower that can **teleport** (a sorc) is the party's taxi. At the start of each quest whose area has no waypoint (Catacombs 4, Radament's sewers, Durance 3, Chaos Sanctuary, Throne...), it teleports there, opens a town portal and comes back through it. Everyone else waits in town (up to `TaxiWait` seconds) and takes that portal instead of walking - including when they're only helping the taxi with its own quest, so nobody chases it area by area. When the taxi runs that quest itself, it doesn't come back: it waits by its portal and starts the quest from there, without the usual trip to town and second teleport down. If the taxi can't make it, they carry on like normal.

### Sharing runes

At the start of a game, each member posts which runes it still needs for a runeword it has the base for, and which runes it carries but has no use for. If one member's spare is another's missing rune, both walk to the act 1 stash, the giver drops the rune and the other picks it up - then SoloPlay makes the runeword as usual.

- A member never gives away a rune that is part of any runeword it is set up to make itself, or one set aside for a cube recipe.
- If two members need the same rune, it goes to the one with the fewest runes missing.
- The giver only drops once the taker is standing there, and takes the rune back if it isn't picked up.
- Every hand-off is in the console: "Sharing runes: ...", "Gave ... a Lem rune", "Got a Lem rune from ...".

Turn it off with `ShareRunes: false`.

## Starting a new group from nothing

You don't have to make accounts or characters by hand. In the manager, give each profile the account name, password and character name you want and name the profile by class as usual (`SCL-PAL`, `SCL-SORC`...). On first start, if the account doesn't exist it is created with that name and password, and if the character isn't on it, it is created with that name. If the account name is already taken by someone else (or the password is wrong) the profile stops with a message and your profile settings are left alone. `MakeAccountFromProfile: false` in `OOG/StarterConfig.js` turns this off.

## When the host keeps dying

- The host comes back into the same game after a chicken, a death or a crash, and carries on with the next run.
- A run it went down in twice in one game is skipped for the rest of that game.
- For its next `DangerCooldownGames` games it doesn't lead that run: another member who needs it runs it with the host following, or it is left out.

## Party commands

Double-click `Party Command.bat` and type one of:

| Command | What it does |
|---|---|
| `end` | End this game after the current run |
| `skip tristram` | Leave a run out, every game, until you unskip it |
| `unskip tristram` | Put it back |
| `status` | Print what the party is doing in the host's console |

The host reads the command after its current run.

## Game report

At the end of each game the host prints one line - minutes, runs done, runs left out, how often the host had to come back, members - and adds a row to `d2bs/kolbot/logs/party-report.csv`, so you can see over a day which games went well.

## Stall safety net

If nobody in the game has moved or made progress for `StallMinutes`, each member leaves and the party starts a fresh game. It's there for the stalls nobody thought of.

## Rush (new characters catch up fast)
> **Default now: `RushUseScripts: true`.** The rush runs the party's normal quest scripts (taxi to the area, everyone goes in and clears together, the new character gets credit) instead of kolbot's AutoRush chat protocol. The AutoRush description below only applies with `RushUseScripts: false`.

Add a brand new character to a party that's already ahead and it doesn't have to walk every act. When the member furthest behind is at least `RushWhenBehindActs` acts behind everyone else (or everyone else is in a later difficulty), **that character makes the game and the party's teleporter (sorc) rushes it** through the quests it still needs - staff, Summoner, Duriel, Travincal, Mephisto, Diablo - up to the act the rest of the party is in.

- The new character **makes the game on purpose**: quest objects (Tal Rasha's tomb, the Travincal orb, the Durance) follow the game maker, so the one being rushed has to host - otherwise it can't get through the boss portals. This is how kolbot's own rush is built too.
- The new character runs **kolbot's own `scripts/Rushee.js`** and the sorc runs **kolbot's own AutoRush** routines (`libs/systems/autorush`), unchanged. They talk in game chat: "1" come through my portal, "2" go back to town, "changeact N" travel to the next act. Rushee.js handles the staff, NPC talks and act travel itself.
- Everyone else waits in town and follows the act changes (the rusher waits for the whole party to be in the next act).
- When it's done the sorc says "quit", everyone leaves, and the next game is normal party play - the new character is usually still the furthest behind, so it hosts and everyone helps it level.
- If a rush fails 3 times in 3 hours without the new character reaching a new act, party mode stops trying and plays normally.

### Collect Logs (for bug reports)
`Collect Logs.bat` zips the last 2 days of party logs to your Desktop with accounts, passwords, CD keys, proxies, IP addresses and your Windows user name removed. See [TESTING.md](TESTING.md) for what's in it.

### Stream Overlay (D2BotNG console on stream)
`Tools\StreamOverlay\console-overlay.html` shows D2BotNG's console like a stream chat box for Streamlabs / OBS: add it as a **Browser Source** (Local file, 480x600). It reads D2BotNG's live console on this PC; accounts, keys and proxies are hidden. Options and steps are in `Tools\StreamOverlay\README.md`.

### Solo quests (multiplayer-weird quests)
`SoloQuests: ["cube", "staff", "cows"]` lists quests that misbehave in multiplayer. A follower that still needs one goes straight to solo catch-up (no waiting for `CatchUpAfterFails` failures). The host never does. Give-up and `MaxCatchUpGames` still apply. *(Suggested by duellvandezande69 on the forum.)*

### Quest-state log (desync reports)
Each time the host picks the next script, it logs every member's quest state, e.g. `needs step 12 shenk | scl-barb=done(needs) scl-pal=open ...`, in `logs/party-events-<profile>.log` (type `needs`). The same flags are published in each member's `.soloplay/party/<profile>.game.json` (`quests`). Turn off with `NeedsLog: false`.

### Holding for the party
- **Taxi hold** (`TaxiHoldSeconds`): the taxi stays by its portal instead of going back to town, so the party can come through.
- **Boss hold** (`BossHoldSeconds`, `BossHoldHp`): for quest bosses, everyone must be in the area before the kill is finished, so nobody misses the quest.
- **Hurt helpers** (`HurtHelpHp`): when the one being helped is below that life %, helpers stay close and clear around it.

### Gear goals and phases (`Settings/PartyGoals.json`)
Optional targets per profile (resists as shown in Hell, hp, fcr/fhr, Enigma) and phases (sorc geared to taxi, pal geared to host, the rest geared out). `party_status.py` shows who is short of what. The profile with `"enigma": true` gets Jah, Ith and Ber from the others first, and the others stop collecting/making Enigma until it has its own.

### Live status and event log
`EventLog` writes `logs/party-events-<profile>.log` (events plus a snapshot every `EventSnapshotSeconds`). `python party_status.py` summarises all profiles, gear goals, problems and step times from those files.

### Stuck-in-place guard
Repeated "Failed move" without actually moving: after 30s it hops to a nearby spot, after 3 hops or 90s it leaves the game cleanly.

### Catch-up mode
With host rotation the furthest-behind member hosts, so this is only needed when a follower is stuck on a quest but isn't the one furthest behind. When a follower fails the same quest in `CatchUpAfterFails` party games in a row, it switches to **catch-up mode**: it makes its own games and plays normal solo SoloPlay until those quests are done, then rejoins the party. The leader doesn't wait for it meanwhile and keeps making games in the difficulty it needs. After `MaxCatchUpGames` solo games it rejoins anyway.

Progress is kept in `.soloplay/party/<profile>.stuck.json` (delete it to cancel catch-up).

## Bot Viewer (all game windows in one place)

`Tools\BotViewer\Bot Viewer.bat` (the full setup also has a `Bot Viewer.bat` next to D2BotNG.exe) opens one window with a **live picture of every Diablo II window** in a grid - the same live previews Windows shows on Alt+Tab, so it costs almost nothing. Under each picture: the character, level and class, where it is and what it's doing, whether it's with the leader, and life/mana bars (from the party files).

- Click a picture, or press **1-9**, to bring that game to the front.
- **Tuck game windows behind this one** moves every game window behind the viewer, so they stop covering your screen.
- **Keep on top** keeps the viewer above other windows.
- Game windows have to be shown (not hidden in D2BotNG, not minimized) for their picture to update. They can sit behind other windows.

Needs Windows 10/11 and the built-in Windows PowerShell - nothing to install.

## Arrange Bots (game windows side by side, no overlap)

`Tools\ArrangeBots\Arrange Bots.bat` (the full setup has an `Arrange Bots.bat` next to D2BotNG.exe):

- Switches Diablo II to **640x480** so the windows are smaller - three fit across a 1920 wide screen, up to six on a 1080p monitor with no overlap. It's the game's own setting (kept in the registry, shared by every bot) and takes effect when each game restarts. The old value is saved to `ArrangeBots-resolution-backup.txt`; run `ArrangeBots.ps1 -Resolution 800` to go back.
- **Lines every game window up** in a grid that fits your screen (worked out from the real window size, so any monitor works), shows hidden or minimized games, and keeps doing it while bots restart. Close its window to stop.

Diablo II 1.14d can't scale its window; stretching add-ons like cnc-ddraw rescale the mouse messages D2BS clicks with, so they aren't used.

## Install

1. Copy this folder over `d2bs/kolbot/libs/SoloPlay/`.
2. Copy `+setup/PartySettings.js` to `Settings/PartySettings.js` and edit it:
   ```js
   Enabled: true,
   Groups: {
     "SCL-PAL": ["SCL-SORC"],   // leader: [followers]
   },
   ```
   **Make the tankiest character the leader** - it walks into every fight first.
3. D2BotNG profiles (all on the same PC):
   - Entry script: `D2BotSoloPlay.dbj` for **every** member (not D2BotFollow.dbj)
   - Normal SoloPlay profile names (`SCL-PAL`, `SCL-SORC`...) with the **same prefix**, same realm, each with its own key list
4. Start the **followers first** (status: "Party :: Waiting for leader..."), then the leader.

> If you run D2BotNG from a copied folder, check `d2botng.json` (`basePath`) and `data/ng/frameworks.json` (`d2bsPath`) point at that folder, and that `d2bs/d2bs.ini` has a section for each profile - otherwise the game loads scripts from a different copy.

## TCP/IP / offline

Offline TCP/IP has no battle.net lobby. The host clicks **Host**. The joiner clicks **Join** and types an IP address. Party followers used to stop with `TcpJoin is unsupported.` That stop stays for a profile that is not in an enabled party. In party mode the joiner waits, then types `HostIP`.

In-game play (the script list, portals, waiting, battle orders) is the same as a battle.net party. Only the out-of-game screens change.

### Profile Mode

D2BotNG **Mode** is fixed on the profile. It does not change from game to game.

| Profile | D2BotNG Mode | Entry script |
|---|---|---|
| The `Groups` leader | **Host TCP/IP** | `D2BotSoloPlay.dbj` |
| Every follower | **Join TCP/IP** | `D2BotSoloPlay.dbj` |

Do not use `D2BotFollow.dbj`. SoloPlay still has to level the character.

`HostRotation` is turned off for these profiles and logged once when the entry script starts. With the default `HostRotation: true` the line begins `TCP/IP mode: HostRotation forced off (D2BotNG Mode is fixed per profile).` The `Groups` leader is the only host. A Join TCP/IP profile cannot create a game, so it cannot rotate into the host seat. If the leader is set to Join TCP/IP, or a follower is set to Host TCP/IP, the profile prints a warning at startup.

### HostIP

In `Settings/PartySettings.js`:

```js
HostIP: "127.0.0.1",
```

- **Same PC:** leave `127.0.0.1`. Every game client on this machine joins the host through localhost.
- **Different PCs:** set `HostIP` to the **host PC's LAN address** (the machine running the Host TCP/IP profile). That is the address the joiner types into the IP box.

The party still talks through files in `libs/SoloPlay/.soloplay/party`. Those files are on local disk. Bots on different PCs can only coordinate if every client reads and writes that **same folder** (a shared drive mapped to the same path). `HostIP` is only the game connection. An existing `PartySettings.js` that does not mention `HostIP` already defaults to `127.0.0.1`.

### Start order

1. Start the **followers** first. Each one goes Main Menu → Other Multiplayer → TCP/IP → **Join**, then sits on the Enter IP screen. Status: `Party :: Waiting for <leader> to be in game` (or the usual "waiting for leader" line). They do not click OK yet.
2. Start the **leader**. It clicks **Host**, picks its character, and picks a difficulty on the single-player difficulty screen (the lowest difficulty any online member still needs, same as `Party.chooseDifficulty`).
3. When the leader is in game, its party file says it is in game and hosting. Each follower types `HostIP`, clicks OK, picks its character, and joins. There is no game name and no password.
4. When the host leaves, the TCP/IP game ends for everyone. Followers land back on the TCP/IP menu or the Enter IP screen and wait for the next game. They do not open the battle.net join window. A failed connect (`Unable to connect`) is dismissed and they wait again.

### Limits

- **Host rotation is off.** Quests that only work in a game made by someone who has not finished them (Khalim's Will) are not fixed by rotation here, because the joiner cannot host that game.
- **Rush** that needs the character who is behind to make the game only works when that character is the Host TCP/IP profile.
- **Catch-up** (a follower making its own solo games) does not work on a Join TCP/IP profile. It cannot create a game.
- **No lobby.** Game name and password are not used. Rejoining after a chicken is not a lobby rejoin: if the host leaves, the game is gone and the next one is a new Host click. When the TCP/IP game itself has no name, the host publishes one id (`tcpip-` plus the time that game started) and every member uses that id, so they still agree which game they are in. The next host game gets a new id.
- **One client per CD key**, same as any multi-window setup. TCP/IP still needs a key in each running game.
- Realm does not matter. The profiles still need the same character mode (all softcore expansion, and so on) so the characters can share a game.

The screen after a game ends has to be confirmed in game. This build handles the screens kolbot actually has: the TCP/IP menu (`TcpIp`: Host / Join / Cancel), the Enter IP dialog (`TcpIpEnterIp`), the unable-to-connect popup (`TcpIpUnableToConnect`), the shared character-select screens, and the single-player difficulty screen (`SelectDifficultySP`). The kolbot sdk has no separate TCP/IP difficulty location. The host clicks `Controls.TcpIpHost`. The joiner clicks `Controls.TcpIpJoin`, writes `HostIP` into `Controls.IPAdress`, and clicks `Controls.IPAdressOk` (those are the control names in kolbot, including the spelling of `IPAdress`).

## Settings (`Settings/PartySettings.js`)

| Setting | Default | What it does |
|---|---|---|
| `Enabled` | false | Master switch. Off = every profile plays solo |
| `Groups` | | `"leader": ["follower", ...]` using profile names |
| `WaitForMembers` | 120 | Seconds the leader waits at game start for online followers |
| `PlanTimeout` | 30 | Seconds the leader waits for followers to say what they need |
| `SyncTimeout` | 15 | Minutes the party waits on a slow member before moving on |
| `LeaderLostTimeout` | 10 | Seconds before followers leave after the leader disappears |
| `HostRejoinWait` | 75 | When the host chickens, dies or drops, the others wait this many seconds in town while it goes back into the same game and carries on. 0 = leave right away |
| `PortalWait` | 60 | In town with no waypoint to where the one you follow is: wait this long for a party portal before walking |
| `StaleAfter` | 300 | Seconds before a silent member counts as offline |
| `SyncDifficulty` | true | Make games in the lowest difficulty any member needs |
| `LeaderLedScripts` | true | Shared scripts: follower fights alongside the leader instead of running its own copy |
| `FollowDistance` | 7 | Helpers move back to who they follow past this many yards |
| `AssistRange` | 12 | With no shared target, helpers only clear this close |
| `LeaderPortals` | true | Leader drops portals in new areas for followers |
| `LeaderWaits` | true | Leader pauses when a follower falls behind |
| `WaitDistance` | 25 | Yards back that counts as "behind" |
| `MaxWaitSeconds` | 8 | Longest catch-up pause (only right after a move) |
| `HostRotation` | true | Furthest-behind member hosts the games, everyone joins to catch it up. Forced off for TCP/IP profiles |
| `HostIP` | 127.0.0.1 | IP followers type to join a TCP/IP host. The host PC's LAN address when the bots are not on one machine |
| `MakeWay` | true | Helpers right next to a leader that keeps failing to move step behind it for a few seconds (narrow walkways, doors) |
| `ShareRunes` | true | Members hand each other runes someone needs for a runeword (see Sharing runes) |
| `DangerCooldownGames` | 3 | A run the host went down in twice in one game is left to the others for this many of its next games. 0 = off |
| `StallMinutes` | 12 | Nobody moved or made progress for this long: leave the game and start fresh. 0 = off |
| `GameReport` | true | One "Game report" line per game, plus a row in `logs/party-report.csv` |
| `Commands` | true | Take commands from `Party Command.bat` |
| `Rush` | true | The party's teleporter rushes a far-behind member through the act bosses |
| `RushWhenBehindActs` | 1 | How many acts behind (another difficulty = always) before rushing |
| `RushStepMinutes` | 5 | Minutes per boss before a rush counts as stuck and the rush game ends. 0 = no limit |
| `Rusher` | "" | Profile that rushes; empty = highest level member that can teleport |
| `HoldAtPortal` | true | Followers wait at the leader's portal while it's in town; leader returns through it |
| `BossWaitNeeders` | 90 | At a boss, wait this long for a member that still needs the quest (it can't get credit once the boss is dead) |
| `PortalHoldMinutes` | 10 | How long followers keep waiting at that portal (town trips and TownChicken) before going to find the leader |
| `GatherWait` | 30 | Seconds the runner waits for its helpers (and BO) when it arrives by waypoint/portal or comes back from town (0 = off) |
| `BossWait` | 45 | Same, when it walks into a boss / quest area |
| `BattleOrders` | true | Party member with BO buffs everyone at each regroup |
| `Taxi` | true | A teleporting follower opens portals to quest areas for everyone |
| `TaxiWait` | 90 | Seconds the others wait in town for the taxi's portal |
| `CatchUpAfterFails` | 2 | Failed party games on the same quest before a follower goes solo to catch up |
| `MaxCatchUpGames` | 6 | Most solo catch-up games before rejoining anyway |
| `SoloQuests` | cube, staff, cows | Quests a follower catches up on solo straight away |
| `NeedsLog` | true | Log every member's quest state when the host picks a script |
| `RushUseScripts` | true | Rush with the normal party quest scripts instead of AutoRush |
| `RushHelp` / `RushHelpMinHp` | true / 40 | Helpers stay with the one being rushed |
| `TaxiHoldSeconds` | 120 | Taxi waits at its portal this long instead of going to town (0 = old behaviour) |
| `BossHoldSeconds` / `BossHoldHp` | 60 / 60 | Hold the quest-boss kill until everyone is there |
| `HurtHelpHp` / `HurtHelpDistance` / `HurtHelpRange` | 70 / 4 / 20 | Helpers stick close when the one helped is hurt |
| `ProfileSkip` | {} | `{ "profile": ["script"] }` scripts a profile never runs itself |
| `EventLog` / `EventSnapshotSeconds` | true / 30 | Event log and snapshots |
| `MaxGameMinutes` | 150 | Hard cap on a party game |
| `Debug` | false | Print every party step to the D2BotNG console |

## What you'll see

Console (with `Debug: true`):
```
[Party] Party mode ON - role: follower | host: scl-barb | configured leader: scl-pal | members: scl-pal, scl-sorc, scl-barb | host rotation on (furthest behind hosts)
[Party] This game's host: scl-barb (furthest behind)
[Party] Partied with leader scl-pal
[Party] Starting with scl-sorc (expected: scl-sorc) | in party: scl-sorc
[Party] Step 1: den | running: scl-pal, scl-sorc
[Party] Portal down in Cold Plains for scl-sorc
[Party] MySorc collected den reward from akara
[Party] Leader left the game - leaving and waiting for the next one
[Party] MySorc teleporting ahead to Catacombs Level 4 for andariel
[Party] Taxi portal is open to Catacombs Level 4
[Party] MyPal took MySorc's portal to Catacombs Level 4
[Party] MyBarb failed travincal in a party game (2/2)
[Party] scl-barb is playing solo to catch up on: travincal
[Party] MyBarb is caught up - rejoining the party next game
```
Overhead: `Party: holding at <leader>'s portal`, `Party: regrouping for Battle Orders`, `Party: Battle Orders!`, `Party: waiting for scl-sorc`, `Party: going to <name> (<area>)`, `Party: looking for <name>'s portal`.

## Debugging

Live state is in `.soloplay/party/` (delete any time to reset):
- `<profile>.oog.json` - status, game it's in, difficulty it wants
- `<profile>.stuck.json` - quests a follower keeps failing in party games (catch-up mode)
- `<profile>.game.json` - area/position, current target, and the party fields: `step`, `phase`, `script`, `needers` (leader) or `needsStep`, `needs`, `doneStep`, `running` (followers)

## Files changed vs. stock SoloPlay

| File | Change |
|---|---|
| `Modules/Party.js` | New - all party logic |
| `+setup/PartySettings.js` | New - settings template |
| `OOG/SoloEntry.js`, `OOG/OOGOverrides.js` | Followers join instead of create; leader picks party difficulty; party heartbeat. TCP/IP: host clicks Host and picks difficulty, followers type `HostIP` once the host is in game |
| `Core/LoaderOverrides.js` | `Loader.run` split into `Loader.runIndexedScript` so one script can run on its own (solo unchanged) |
| `SoloPlay.js` | Uses the party loop when enabled; fixes the `SimpleParty` require path (`../modules/workers/SimpleParty`) |
