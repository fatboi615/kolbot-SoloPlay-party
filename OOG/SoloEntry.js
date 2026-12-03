/**
*  @filename    SoloEntry.dbj
*  @author      theBGuy
*  @desc        Entry script for SoloPlay leveling system
*
*
*  @typedef {import("./sdk/globals")}
*  @typedef {import("./libs/SoloPlay/globals")}
*/

// No touchy!
include("critical.js"); // required

// ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
// First run on an install that never ran kolbot's setup.bat: make SoloPlay's own config files from the
// +setup templates (same as setup.bat does). Existing files are never touched.
(function () {
  [
    ["+setup/StarterConfig.js", "OOG/StarterConfig.js"],
    ["+setup/Settings.js", "Settings/Settings.js"],
    ["+setup/AdvancedSettings.js", "Settings/AdvancedSettings.js"],
  ].forEach(function (f) {
    const src = "libs/SoloPlay/" + f[0];
    const dest = "libs/SoloPlay/" + f[1];
    try {
      if (!FileTools.exists(dest) && FileTools.exists(src)) {
        FileTools.writeText(dest, FileTools.readText(src));
        print("ÿc8SoloPlayÿc0 :: created " + dest + " from the +setup template (first run)");
      }
    } catch (e) {
      print("ÿc1SoloPlayÿc0 :: couldn't create " + dest + " - " + (e.message || e));
    }
  });
})();

const { StarterConfig } = (function () {
  if (!FileTools.exists("libs/SoloPlay/OOG/StarterConfig.js")) {
    throw new Error("Missing SoloPlay StarterConfig.js file. Please run setup.bat to generate it.");
  }
  
  return require("./StarterConfig");
})();

/**
 * @todo
 *   - re-structure to use datafile for login info instead of writing to d2bot#
 *   - need to hanlde single player and online logging in
 *   - need to handle someone using a premade account
 */

// the only things we really need from these are their oog checks
includeSystemLibs();

// solo specific
include("SoloPlay/critical.js");
include("SoloPlay/OOG/OOGOverrides.js");

// is this needed? soloplay doesn't run in default.dbj anymore
include("SoloPlay/Core/ConfigOverrides.js");

// party mode - several soloplay profiles in one game (see SoloPlay/Settings/PartySettings.js)
const SoloParty = require("../Modules/Party");

if (typeof Starter.AdvancedConfig[me.profile] === "object") {
  Object.assign(Starter.Config, Starter.AdvancedConfig[me.profile]);
}
delete Starter.AdvancedConfig;

// initialize data files
if (DataFile.init()) {
  Starter.firstRun = true;
}

!FileTools.exists(CharData.filePath) && CharData.create();
!FileTools.exists(CharData.login.filePath) && CharData.login.create();
Settings.logPerformance && Tracker.initialize();

/**
 * OOG entry loop: waits on the game handle/profile, then dispatches to LocationAction each cycle.
 */
function main () {
  debugLog(me.profile);
  addEventListener("copydata", Starter.receiveCopyData);
  addEventListener("scriptmsg", Starter.scriptMsgEvent);

  let oogTick = getTickCount();
  // how many loops me.ingame has been false since we were in a TCP/IP game (act changes flicker)
  let tcpLeft = 0;

  while (!Starter.handle) {
    delay(3);
  }

  DataFile.updateStats("handle", Starter.handle);
  D2Bot.handle = Starter.handle;
  delay(500);

  load("threads/heartbeat.js");

  // TCP/IP join has no lobby. Party mode types the host IP (OOGOverrides). A solo TcpIpJoin still stops.
  if (Profile().type === sdk.game.profiletype.TcpIpJoin && !SoloParty.configuredLeader) {
    D2Bot.printToConsole("TcpJoin is unsupported.");
    D2Bot.stop();
  }

  if (SoloParty.enabled) {
    SoloParty.validate();
    SoloParty.oogHeartbeat(true);
  }

  Starter.gameCount = (DataFile.getStats().runs + 1 || 1);

  while (!Object.keys(Starter.gameInfo).length) {
    delay(rand(200, 1500));
    D2Bot.requestGameInfo();
    delay(500);
  }

  if (Starter.gameInfo.error) {
    ControlAction.timeoutDelay("Crash Delay", Starter.Config.CrashDelay * 1e3);
    Starter.BNET && D2Bot.updateRuns();
  }

  DataFile.updateStats("debugInfo", JSON.stringify({ currScript: "none", area: "out of game" }));

  while (!Object.keys(Starter.profileInfo).length) {
    delay(rand(200, 1500));
    D2Bot.getProfile();
    delay(500);
  }

  while (true) {
    // returns true before actually in game so we can't only use this check
    while (me.ingame) {
      tcpLeft = 0;
      // returns false when switching acts so we can't use while
      if (me.gameReady) {
        Starter.isUp = "yes";

        if (!Starter.inGame) {
          Starter.gameStart = getTickCount();
          Starter.lastGameStatus = "ingame";
          Starter.inGame = true;
          DataFile.updateStats("runs", Starter.gameCount);
          DataFile.updateStats("ingameTick");
          Settings.logPerformance && Tracker.update((getTickCount() - oogTick));
          oogTick = 0;
          D2Bot.updateStatus("In-Game :: Initializing threads...");
          // followers wait on this flag before they type HostIP. TCP/IP never opens the lobby create-game window,
          // which is where a battle.net host normally calls markHosting.
          if (Profile().type === sdk.game.profiletype.TcpIpHost && SoloParty.configuredLeader) {
            SoloParty.markHosting(true);
          }
        } else {
          // Tracker
          if (Settings.logPerformance) {
            if (getTickCount() - Tracker.tick > Time.minutes(3)) {
              Tracker.tick = getTickCount();

              try {
                Tracker.update();
              } catch (e) {
                console.error(e);
              }
            }
          }
        }
      }

      SoloParty.oogHeartbeat();
      delay(1000);
    }

    // was in game so start recording oog time
    Starter.inGame && oogTick === 0 && (oogTick = getTickCount());
    Starter.isUp = "no";

    // TCP/IP never passes through the lobby, which is where Starter.inGame is normally cleared.
    // Dropping back to the TCP/IP menu (host left, game over) has to look like a new game to followers.
    // me.ingame also goes false for a moment on an act change, so a single miss is not "game over"
    // unless a TCP/IP menu is actually on screen.
    if (!me.ingame && Starter.inGame
      && (Profile().type === sdk.game.profiletype.TcpIpHost
        || Profile().type === sdk.game.profiletype.TcpIpJoin)) {
      tcpLeft += 1;
      let tcpLoc = -1;
      try {
        tcpLoc = getLocation();
      } catch (e) {
        tcpLoc = -1;
      }
      // Character select and the difficulty screen are out of game. If LocationAction runs
      // while Starter.inGame is still set, the host is logged into the next game before
      // this one is marked over and the shared game id never changes.
      let tcpMenu = tcpLoc === sdk.game.locations.TcpIp
        || tcpLoc === sdk.game.locations.TcpIpEnterIp
        || tcpLoc === sdk.game.locations.TcpIpUnableToConnect
        || tcpLoc === sdk.game.locations.MainMenu
        || tcpLoc === sdk.game.locations.OtherMultiplayer
        || tcpLoc === sdk.game.locations.Disconnected
        || tcpLoc === sdk.game.locations.CharSelect
        || tcpLoc === sdk.game.locations.CharSelectNoChars
        || tcpLoc === sdk.game.locations.CharSelectConnecting
        || tcpLoc === sdk.game.locations.CharSelectPleaseWait
        || tcpLoc === sdk.game.locations.SelectDifficultySP;
      if (tcpMenu || tcpLeft >= 3) {
        if (Profile().type === sdk.game.profiletype.TcpIpHost && SoloParty.configuredLeader) {
          SoloParty.markHosting(false);
        }
        Starter.inGame = false;
        Starter.lastGameStatus = "ready";
        tcpLeft = 0;
      }
    } else {
      tcpLeft = 0;
    }

    LocationAction.run();
    SoloParty.oogHeartbeat();
    delay(1000);
  }
}
