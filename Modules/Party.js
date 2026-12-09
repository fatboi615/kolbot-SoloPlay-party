/**
*  @filename    Party.js
*  @desc        Party mode for Kolbot-SoloPlay. Lets several SoloPlay profiles share one game and level together.
*  @see         libs/SoloPlay/Settings/PartySettings.js for settings and a plain-english overview.
*
*  Communication is done with small json files in libs/SoloPlay/.soloplay/party/ (every profile runs on the same pc).
*  Each profile owns two files and is the only one that writes them:
*    <profile>.oog.json   written by the entry script (D2BotSoloPlay.dbj), both out of game and in game.
*                         status, game name/pass the profile is in, difficulty it wants, char name.
*    <profile>.game.json  written by the in-game main thread (SoloPlay.js).
*                         position + the party protocol fields (step/phase/script/needers, needs, doneStep...)
*
*  In-game protocol (leader drives it, everyone else reacts):
*    1. leader writes phase "plan" + step N + where in the script list we are (from)
*    2. every follower answers with needsStep = N and needs = [scripts it still wants from that point]
*    3. leader picks the first script anyone (leader included) needs, writes phase "run" + script + needers
*    4. needers run the script themselves (all at once, so they fight together); everyone else assists a needer
*    5. each member writes doneStep = N when finished; leader waits (helping) until all needers are done
*    6. repeat. When nobody needs anything else the leader writes phase "end" and the game ends.
*/

(function (module) {
  const DIR_PARENT = "libs/SoloPlay/.soloplay";
  const DIR = DIR_PARENT + "/party";
  const SETTINGS_FILE = "libs/SoloPlay/Settings/PartySettings.js";
  const DIFFS = ["Normal", "Nightmare", "Hell"];

  /** @param {*} str */
  const lc = function (str) {
    return String(str || "").toLowerCase();
  };

  const defaults = {
    Enabled: false,
    Groups: {},
    WaitForMembers: 120,
    PlanTimeout: 30,
    SyncTimeout: 15,
    LeaderLostTimeout: 10,
    // the host chickens / dies / drops: the others wait this long in town for it to come back into the same game
    // (it rejoins and carries on from the next step) instead of everyone starting over. 0 = leave right away
    HostRejoinWait: 75,
    // in town with no waypoint to where the one we follow is: wait this long for a party portal before walking
    PortalWait: 60,
    StaleAfter: 300,
    SyncDifficulty: true,
    AssistRange: 12,
    FollowDistance: 7,
    // followers right next to a leader whose move keeps failing step behind it (narrow walkways, doors)
    MakeWay: true,
    // members hand each other runes: one that somebody needs for a runeword (and its owner doesn't) is dropped in
    // town at the start of a game for the one who needs it
    ShareRunes: true,
    // a run the host went down in twice in one game is left to the others for this many of the host's next games
    // (someone else who needs it runs it with the host behind them; if nobody does, it's skipped). 0 = off
    DangerCooldownGames: 3,
    // nobody in the game has moved or made progress for this many minutes: leave it and start fresh. 0 = off
    StallMinutes: 12,
    // one line per game in the console and in logs/party-report.csv (time, runs, restarts, who was there)
    GameReport: true,
    // read commands from libs/SoloPlay/.soloplay/party/command.txt (end / skip <run> / unskip <run> / status)
    Commands: true,
    LeaderLedScripts: true,
    LeaderPortals: true,
    LeaderWaits: true,
    WaitDistance: 25,
    MaxWaitSeconds: 8,
    MaxGameMinutes: 150,
    CatchUpAfterFails: 2,
    MaxCatchUpGames: 6,
    Taxi: true,
    TaxiWait: 90,
    // the taxi stays at the portal it opened (clearing what comes close) until the party comes through, instead
    // of going back to town and walking through the portal again. Seconds it waits there at most. 0 = old way.
    TaxiHoldSeconds: 120,
    HostRotation: true,
    // followers type this on the TCP/IP "Enter IP" screen. 127.0.0.1 on one PC; the host's LAN address otherwise.
    HostIP: "127.0.0.1",
    HoldAtPortal: true,
    PortalHoldMinutes: 10,
    GatherWait: 30,
    BossWait: 45,
    // at a boss, wait up to this long when someone who still needs that quest isn't there yet
    // (usually on a town trip) - cheaper than everyone walking the whole area again for a dead boss
    BossWaitNeeders: 90,
    // the kill of a quest boss waits (up to BossHoldSeconds) until everyone who needs the quest is in the area -
    // once the boss is below BossHoldHp % life. Someone in town / not through the portal yet would miss the quest.
    // 0 = off
    BossHoldSeconds: 60,
    BossHoldHp: 60,
    // every bot appends what it does to logs/party-events-<profile>.log (+ a snapshot every EventSnapshotSeconds)
    // so what the party is doing can be read from one place. 0 = off
    EventLog: true,
    // scripts a profile never runs for itself (others who need them still run them): { "scl-necro": ["templeruns"] }
    ProfileSkip: {},
    SoloQuests: [],
    NeedsLog: true,
    // helpers stay this close / clear this much further while the one they help is below HurtHelpHp % life
    HurtHelpHp: 70,
    HurtHelpDistance: 4,
    HurtHelpRange: 20,
    EventSnapshotSeconds: 30,
    Rush: true,
    RushWhenBehindActs: 1,
    // a rush that hasn't finished after this many minutes per act-boss (+1 step's worth) is stuck - kolbot's
    // Rushee/AutoRush wait on each other forever when something goes wrong. The rush game ends and normal play
    // resumes. 0 = no limit
    RushStepMinutes: 5,
    // other members go out and fight next to the rusher during a rush; back to town below RushHelpMinHp % life
    RushHelp: true,
    RushHelpMinHp: 40,
    // true = no kolbot AutoRush: whoever is behind hosts and the normal SoloPlay scripts (chaos, andariel...) run
    // with the party - the teleporter drops a portal at the entrance, everyone goes in and clears together
    RushUseScripts: true,
    Rusher: "",
    BattleOrders: true,
    Debug: false,
  };

  const settings = (function () {
    let user = {};
    try {
      if (FileTools.exists(SETTINGS_FILE)) {
        user = require("../Settings/PartySettings") || {};
      }
    } catch (e) {
      console.warn("Party :: failed to load PartySettings.js - " + (e.message || e));
      user = {};
    }
    return Object.assign({}, defaults, user);
  })();

  const myProfile = lc(me.profile);

  // work out which group (if any) we belong to
  const group = (function () {
    const groups = settings.Groups || {};
    for (let lead in groups) {
      if (!groups.hasOwnProperty(lead)) continue;
      const followers = (Array.isArray(groups[lead]) ? groups[lead] : [groups[lead]])
        .map(lc)
        .filter(function (p) {
          return !!p && p !== lc(lead);
        });
      if (lc(lead) === myProfile || followers.includes(myProfile)) {
        return { leader: lc(lead), followers: followers };
      }
    }
    return null;
  })();

  const enabled = !!settings.Enabled && !!group;

  /**
   * D2BotNG Mode is Host TCP/IP or Join TCP/IP. That choice is fixed on the profile, so a joiner
   * cannot take a turn making games.
   * @returns {boolean}
   */
  const tcpIpProfile = function () {
    try {
      let t = Profile().type;
      return t === sdk.game.profiletype.TcpIpHost || t === sdk.game.profiletype.TcpIpJoin;
    } catch (e) {
      return false;
    }
  };

  /** this load turned HostRotation off because the profile is TCP/IP */
  let tcpRotationForced = false;
  if (enabled && tcpIpProfile() && settings.HostRotation) {
    settings.HostRotation = false;
    tcpRotationForced = true;
  }

  /** the leader from PartySettings - hosts unless someone is behind (HostRotation) */
  const configuredLeader = enabled ? group.leader : "";
  const members = enabled ? [configuredLeader].concat(group.followers) : [];
  // who hosts / plans THIS game. Out of game it's worked out fresh each time (see Party.hostProfile),
  // in game it's frozen to whoever made the game (setHost).
  let leader = configuredLeader;
  let followers = enabled ? group.followers.slice(0) : [];
  let isLeader = enabled && leader === myProfile;
  let isFollower = enabled && !isLeader;
  let role = !enabled ? "solo" : (isLeader ? "leader" : "follower");

  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
  // helpers
  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //

  /** @param {string} name */
  const normDiff = function (name) {
    let str = lc(name);
    if (str === "highest") return "Highest";
    for (let d of DIFFS) {
      if (lc(d) === str) return d;
    }
    return "Normal";
  };

  /** @param {string} name */
  const rank = function (name) {
    let d = normDiff(name);
    return d === "Highest" ? 2 : DIFFS.indexOf(d);
  };

  // ~~~ event log: logs/party-events-<profile>.log, one tab-separated line per event ~~~
  const EVENT_FILE = "logs/party-events-" + lc(me.profile) + ".log";
  let _eventTrimmed = false;
  const pad2 = function (n) {
    return (n < 10 ? "0" : "") + n;
  };
  /**
   * @param {string} type - log | snap | hold | death ...
   * @param {string} msg
   */
  const ev = function (type, msg) {
    if (!settings.EventLog) return;
    try {
      if (!_eventTrimmed) {
        _eventTrimmed = true;
        // keep the file from growing forever: over ~1 MB keep the newest half
        if (FileTools.exists(EVENT_FILE)) {
          let text = String(FileTools.readText(EVENT_FILE) || "");
          if (text.length > 1000000) {
            text = text.slice(text.length - 500000);
            text = text.slice(text.indexOf("\n") + 1);
            FileTools.writeText(EVENT_FILE, text);
          }
        }
      }
      const d = new Date();
      const stamp = d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " "
        + pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
      let where = "";
      try {
        where = me.ingame ? getAreaName(me.area) : "oog";
      } catch (e) {
        where = "?";
      }
      FileTools.appendText(EVENT_FILE, [stamp, lc(me.profile), type, where, String(msg).replace(/[\t\r\n]+/g, " ")].join("\t") + "\n");
    } catch (e) {
      // the event log is a nicety - never let it break anything
    }
  };

  const log = function (msg, toConsole = false) {
    ev("log", msg);
    console.log("ÿc8[Party]ÿc0 " + msg);
    if (toConsole || settings.Debug) {
      try {
        D2Bot.printToConsole("[Party] " + msg, sdk.colors.D2Bot.Blue);
      } catch (e) {
        // not fatal
      }
    }
  };

  const ensureDir = function () {
    try {
      if (!FileTools.exists(DIR)) {
        let folder = dopen(DIR_PARENT);
        folder && folder.create("party");
      }
    } catch (e) {
      // ignore - write will fail and be retried next tick
    }
  };

  /**
   * @param {string} profile
   * @param {"oog" | "game"} kind
   */
  const filePath = function (profile, kind) {
    return DIR + "/" + lc(profile) + "." + kind + ".json";
  };

  /** keep the last good read so a half-written file doesn't make someone "disappear" for one poll */
  const readCache = {};

  /** @param {string} path */
  const readJSON = function (path) {
    try {
      if (!FileTools.exists(path)) return null;
      let text = FileTools.readText(path);
      if (!text) return readCache[path] || null;
      let obj = JSON.parse(text);
      readCache[path] = obj;
      return obj;
    } catch (e) {
      return readCache[path] || null;
    }
  };

  /**
   * @param {string} path
   * @param {object} obj
   */
  const writeJSON = function (path, obj) {
    try {
      ensureDir();
      FileTools.writeText(path, JSON.stringify(obj));
      return true;
    } catch (e) {
      return false;
    }
  };

  /**
   * @param {{ tick?: number }} obj
   * @param {number} seconds
   */
  const fresh = function (obj, seconds) {
    return !!obj && typeof obj.tick === "number" && (Date.now() - obj.tick) < seconds * 1000;
  };

  const tcpGamePrefix = "tcpip-";

  const isTcpHostProfile = function () {
    try {
      return Profile().type === sdk.game.profiletype.TcpIpHost;
    } catch (e) {
      return false;
    }
  };

  /**
   * Id the Host TCP/IP profile published for this stay-in-game. Empty when that file
   * has a real lobby name, or the host has not published one yet.
   * @returns {string}
   */
  const publishedTcpGameId = function () {
    let host = isTcpHostProfile() ? myProfile : (configuredLeader || "");
    if (!host) return "";
    let oog = null;
    try {
      oog = Party.readOog(host);
    } catch (e) {
      return "";
    }
    if (!oog || oog.status !== "ingame" || !oog.hosting || !oog.game) return "";
    let id = String(oog.game);
    return id.indexOf(tcpGamePrefix) === 0 ? id : "";
  };

  /**
   * Game identity shared by the party files. A named game uses me.gamename, so battle.net
   * is unchanged. A nameless TCP/IP game uses the single id the host published.
   * @returns {string}
   */
  const currentGameId = function () {
    let named = "";
    try {
      named = me.gamename || "";
    } catch (e) {
      named = "";
    }
    if (named) return named;
    if (!tcpIpProfile()) return "";
    try {
      if (!(me.ingame && me.gameReady)) return "";
    } catch (e2) {
      return "";
    }
    return publishedTcpGameId();
  };

  const sameGame = function (name) {
    try {
      let mine = currentGameId();
      return !!name && !!mine && lc(name) === lc(mine);
    } catch (e) {
      return false;
    }
  };

  const Party = {
    settings: settings,
    configuredLeader: configuredLeader,
    members: members,
    myProfile: myProfile,
    normDiff: normDiff,
    rank: rank,
    log: log,
    /** set while assisting so we don't steal someone else's quest item */
    blockQuestPickup: false,
  };

  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
  // Host rotation - whoever is furthest behind makes the games, everyone else joins and helps.
  // (Quests like Khalim's Will only work in a game made by someone who hasn't done them.)
  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //

  /**
   * How far along a member is: difficulty it's working on * 10 + act it has reached there.
   * Read from its game file (written in game, kept between games); falls back to its wanted difficulty.
   * @param {string} profile
   */
  Party.progressScore = function (profile) {
    let info = Party.readGameFile(profile);
    // character level breaks ties (lowest level counts as further behind)
    let level = (info && (info.level || (info.progress && info.progress.level))) || 0;
    if (info && info.progress && typeof info.progress.score === "number") return info.progress.score + level / 1000;
    let oog = Party.readOog(profile);
    return rank((oog && oog.wantDiff) || "Normal") * 10 + 1 + level / 1000;
  };

  let _frozenHost = "";
  /** in a game we already ended / left (see initInGame) */
  let _staleGame = false;
  /** we were this game's host and our scripts restarted (TownChicken, a crash) - carry on from this step */
  let _resumeStep = 0;
  /** ...without redoing the scripts we already ran in this game */
  let _resumeRan = [];
  /** ...and with the game report so far */
  let _resumeReport = null;
  /** ...nor walking into the same death again: script -> times our scripts restarted during it in this game */
  let _resumeDied = {};
  let _hostCache = { tick: 0, value: "" };

  /**
   * Another member already hosting a live party game that we could join (the longest-running one).
   * One party, one game: a would-be host joins it instead of starting a second game.
   * @returns {{ profile: string, game: string, since: number, with: string[] } | null}
   */
  const liveHost = function () {
    let found = null;
    let want = rank(Party.myWantDiff());
    for (let m of members) {
      if (m === myProfile) continue;
      let o = Party.readOog(m);
      if (!o || !fresh(o, 20) || o.status !== "ingame" || !o.hosting || !o.game) continue;
      // a game in a harder difficulty than we need is no use to us (we'd have to wait it out)
      if (settings.SyncDifficulty && o.diff && rank(o.diff) > want) continue;
      let since = o.hostingSince || o.tick;
      if (!found || since < found.since) {
        found = { profile: m, game: o.game, since: since, with: [] };
      }
    }
    if (found) {
      found.with = members.filter(function (m) {
        if (m === found.profile || m === myProfile) return false;
        let o = Party.readOog(m);
        return !!o && fresh(o, 20) && o.status === "ingame" && lc(o.game || "") === lc(found.game);
      });
    }
    return found;
  };

  const inGameNow = function () {
    try {
      // TCP/IP games often have no lobby name. me.gameserverip is the address; me.gamename may be empty.
      if (tcpIpProfile()) return !!(me.ingame && me.gameReady);
      return !!(me.ingame && me.gameReady && me.gamename);
    } catch (e) {
      return false;
    }
  };

  /** who should be making games right now */
  Party.hostProfile = function () {
    if (!enabled) return "";
    if (_frozenHost) return _frozenHost;
    if (!settings.HostRotation) return configuredLeader;
    if (Date.now() - _hostCache.tick < 3000) return _hostCache.value;

    const online = members.filter(function (m) {
      return m === myProfile || fresh(Party.readOog(m), Math.min(settings.StaleAfter, 120));
    });
    // configured leader first so it wins ties
    let best = online.includes(configuredLeader) ? configuredLeader : online[0];
    let bestScore = Party.progressScore(best);
    for (let m of online) {
      let score = Party.progressScore(m);
      if (score < bestScore) {
        best = m;
        bestScore = score;
      }
    }
    // a member far behind gets rushed in a game IT makes - that's already `best` (the furthest behind)

    // ...but if another member is already hosting a live party game we can join, that's the party's game:
    // join it instead of starting a second one (that split the party into two games for 1.5 hours)
    if (best === myProfile && !inGameNow()) {
      let live = liveHost();
      if (live) best = live.profile;
    }
    _hostCache = { tick: Date.now(), value: best || configuredLeader };
    return _hostCache.value;
  };

  /**
   * Lock who hosts this game (in game only)
   * @param {string} host
   */
  const setHost = function (host) {
    _frozenHost = host || configuredLeader;
    leader = _frozenHost;
    followers = members.filter(function (m) {
      return m !== leader;
    });
    isLeader = enabled && leader === myProfile;
    isFollower = enabled && !isLeader;
    role = isLeader ? "leader" : "follower";
  };

  /** out of game: remember whether the game we're making/joining is ours */
  Party.markHosting = function (hosting) {
    // when this game started being the party's game - the longest-running host wins if two ever overlap
    Party.oogHeartbeat(true, { hosting: !!hosting, hostingSince: hosting ? Date.now() : 0 });
  };

  let _progress = { tick: 0, value: null };
  /** our own progress, published in the game file */
  const myProgress = function () {
    if (_progress.value && Date.now() - _progress.tick < 10000) return _progress.value;
    try {
      let want = rank(Party.myWantDiff());
      let act = 1;
      if (me.diff === want) {
        act = me.highestAct;
      } else if (me.diff > want) {
        act = 5;
      }
      _progress = { tick: Date.now(), value: { score: want * 10 + act, diff: DIFFS[want], act: act, level: me.charlvl } };
    } catch (e) {
      // keep the last one
    }
    return _progress.value;
  };

  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
  // Catch-up mode - a follower that keeps failing a quest in the party's games
  // (e.g. Khalim's Will: the orb is already broken in a game made by someone who finished it)
  // plays its own solo games until that quest is done, then rejoins the party.
  // State lives in <profile>.stuck.json, written only by the in-game main thread.
  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //

  /** @returns {{ scripts: Record<string, number>, catchUpGames: number }} */
  Party.readStuck = function () {
    let data = readJSON(filePath(myProfile, "stuck"));
    return {
      scripts: (data && data.scripts) || {},
      catchUpGames: (data && data.catchUpGames) || 0,
      // runs we (as host) keep going down in: script -> host games left to stay out of it
      avoid: (data && data.avoid) || {},
      // solo catch-up bookkeeping, counted when a solo game STARTS (most of them end in a chicken, not a clean end)
      soloGame: (data && data.soloGame) || "",
      soloStarted: (data && data.soloStarted) || 0,
      soloSince: (data && data.soloSince) || 0,
      // quests we gave up on after the catch-up games didn't get them done ("script@difficulty") - not tried again
      giveUp: (data && data.hasOwnProperty("giveUp") && Array.isArray(data.giveUp)) ? data.giveUp : [],
    };
  };

  /** runs the user switched off with the "skip" command (shared by the whole party) */
  const controlPath = function () {
    return DIR + "/control.json";
  };
  const readControl = function () {
    let c = readJSON(controlPath());
    return { skip: (c && Array.isArray(c.skip)) ? c.skip : [] };
  };

  /**
   * A command the user dropped in command.txt (one line). The file is emptied once read.
   * @returns {string[]} words, lower case
   */
  const takeCommand = function () {
    if (!settings.Commands) return [];
    const path = DIR + "/command.txt";
    try {
      if (!FileTools.exists(path)) return [];
      let text = String(FileTools.readText(path) || "").replace(/[\r\n]+/g, " ").trim();
      if (!text) return [];
      FileTools.writeText(path, "");
      return text.toLowerCase().split(/\s+/);
    } catch (e) {
      return [];
    }
  };

  /** @param {{ scripts: Record<string, number>, catchUpGames: number }} data */
  const writeStuck = function (data) {
    data.tick = Date.now();
    readCache[filePath(myProfile, "stuck")] = data;
    return writeJSON(filePath(myProfile, "stuck"), data);
  };

  /** scripts we've failed often enough in party games to go do them solo */
  /** quest-state of this character: 1 done, 0 open, -1 unknown */
  Party.questSnapshot = function () {
        const out = {};
        for (let k in questFlags) {
          if (!questFlags.hasOwnProperty(k)) continue;
          try {
            out[k] = typeof me[questFlags[k]] === "boolean" ? (me[questFlags[k]] ? 1 : 0) : -1;
          } catch (e) {
            out[k] = -1;
          }
        }
        ["cube", "amulet", "staff", "cows"].forEach(function (k) {
          try {
            out[k] = stillNeeds(k) ? 0 : 1;
          } catch (e) {
            out[k] = -1;
          }
        });
        return out;
      };

  let _soloSeedTick = 0;
  /**
   * SoloQuests: quests known to misbehave in multiplayer (cube, staff, cows...). A follower that still needs one is put
   * into catch-up right away, without first failing CatchUpAfterFails times in party games.
   */
  const seedSoloQuests = function (data) {
    try {
      const forced = Array.isArray(settings.SoloQuests) ? settings.SoloQuests : [];
      if (!forced.length || !me.ingame || !me.gameReady || Date.now() - _soloSeedTick < 20000) return data;
      _soloSeedTick = Date.now();
      let changed = false;
      forced.forEach(function (script) {
        if ((data.scripts[script] || 0) >= settings.CatchUpAfterFails) return;
        if (gaveUp(script)) return;
        const needed = questScripts.includes(script) ? questNotDone(script) : stillNeeds(script);
        if (!needed) return;
        data.scripts[script] = settings.CatchUpAfterFails;
        changed = true;
        log(me.name + " :: " + script + " is a SoloQuest - catching up solo right away", true);
      });
      if (changed) {
        writeStuck(data);
        _catchUpCache = { tick: 0, value: false };
      }
    } catch (e) {
      // ignore
    }
    return data;
  };

  Party.stuckScripts = function () {
    let data = Party.readStuck();
    if (Party.hostProfile() !== myProfile) data = seedSoloQuests(data);
    return Object.keys(data.scripts).filter(function (s) {
      return data.scripts[s] >= settings.CatchUpAfterFails;
    });
  };

  let _catchUpCache = { tick: 0, value: false };
  /** follower currently playing solo to catch up on quests */
  Party.inCatchUp = function () {
    if (!enabled) return false;
    // furthest behind hosts the party's games instead of going solo
    if (Party.hostProfile() === myProfile) return false;
    if (Date.now() - _catchUpCache.tick < 3000) return _catchUpCache.value;
    _catchUpCache = { tick: Date.now(), value: Party.stuckScripts().length > 0 };
    return _catchUpCache.value;
  };

  Object.defineProperty(Party, "leader", {
    get: function () {
      return enabled ? Party.hostProfile() : "";
    },
  });
  Object.defineProperty(Party, "followers", {
    get: function () {
      let host = Party.hostProfile();
      return members.filter(function (m) {
        return m !== host;
      });
    },
  });
  Object.defineProperty(Party, "isLeader", {
    get: function () {
      return enabled && Party.hostProfile() === myProfile;
    },
  });
  Object.defineProperty(Party, "enabled", {
    get: function () {
      return enabled && !Party.inCatchUp();
    },
  });
  Object.defineProperty(Party, "isFollower", {
    get: function () {
      return enabled && Party.hostProfile() !== myProfile && !Party.inCatchUp();
    },
  });
  Object.defineProperty(Party, "role", {
    get: function () {
      if (!enabled) return "solo";
      if (Party.inCatchUp()) return "catchup";
      return Party.hostProfile() === myProfile ? "leader" : "follower";
    },
  });

  /**
   * Out of game: this profile is a FOLLOWER in its party group (listed under the Groups leader in PartySettings),
   * no matter who hosts right now (HostRotation) and no matter if it is off in solo catch-up.
   * Party.isFollower is false in both of those cases, and that is why a follower sometimes sat through the
   * lobby "Min game time wait" (Starter.Config.MinGameTime) after a chicken.
   * @returns {boolean}
   */
  Party.isGroupFollower = function () {
    return enabled && !!configuredLeader && myProfile !== configuredLeader;
  };

  Party.readOog = function (profile) {
    return readJSON(filePath(profile, "oog"));
  };

  Party.readGameFile = function (profile) {
    return readJSON(filePath(profile, "game"));
  };

  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
  // Out of game (entry script) side
  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //

  /**
   * Read our CharData file WITHOUT CharData.getStats() - that one recreates the file from defaults if it
   * catches it mid-write, and the in-game threads write it all the time.
   * @returns {object | null}
   */
  const readCharData = function () {
    try {
      return readJSON(CharData.filePath);
    } catch (e) {
      return null;
    }
  };

  /** @returns {string} the difficulty this profile wants to play based on SoloPlay's own progression */
  Party.myWantDiff = function () {
    let stats = readCharData();
    if (!stats) return "Normal";
    return normDiff(stats.setDifficulty || stats.highestDifficulty || "Normal");
  };

  let _lastOogWrite = 0;
  let _oogExtra = {};
  /**
   * the last game we were in. Also saved in our oog file (lastGame...) so it survives a game crash, which restarts
   * the entry script too.
   */
  let _lastGame = { game: "", pass: "", diff: "", tick: 0 };
  let _lastGameLoaded = false;
  /** how often we went back into each game - a game that keeps crashing us isn't worth a 4th try */
  let _rejoins = {};
  /** TCP/IP has no lobby game name. One id for this stay-in-game, cleared when we leave. */
  let _tcpStayId = "";
  const loadLastGame = function () {
    if (_lastGameLoaded) return;
    _lastGameLoaded = true;
    try {
      let o = Party.readOog(myProfile);
      if (o && o.lastGame && !_lastGame.game) {
        _lastGame = { game: o.lastGame, pass: o.lastPass || "", diff: o.lastDiff || "", tick: o.lastGameTick || 0 };
      }
      o && o.rejoins && typeof o.rejoins === "object" && (_rejoins = o.rejoins);
    } catch (e) {
      // ignore
    }
  };

  /**
   * Called every loop of the entry script (both out of game and while in game). Throttled to 2s.
   * @param {boolean} [force]
   * @param {object} [extra] - extra fields to remember and publish (e.g. intended game name)
   */
  Party.oogHeartbeat = function (force = false, extra = null) {
    if (!enabled) return;
    loadLastGame();
    extra && Object.assign(_oogExtra, extra);
    if (!force && Date.now() - _lastOogWrite < 2000) return;
    _lastOogWrite = Date.now();

    let inGame = false;
    let [game, pass, diff, charName] = ["", "", "", ""];

    let tcp = tcpIpProfile();
    try {
      inGame = tcp
        ? !!(me.ingame && me.gameReady)
        : !!(me.ingame && me.gameReady && me.gamename);
    } catch (e) {
      inGame = false;
    }

    if (inGame) {
      try {
        game = me.gamename || "";
        if (tcp && !game) {
          // Only the host mints an id. Followers copy that one, so both sides name the same game.
          if (isTcpHostProfile()) {
            if (!_tcpStayId) _tcpStayId = tcpGamePrefix + Date.now();
            game = _tcpStayId;
          } else {
            let shared = publishedTcpGameId();
            if (shared) game = shared;
          }
        }
        pass = me.gamepassword || "";
        diff = DIFFS[me.diff] || "";
        charName = me.name || "";
        game && (_lastGame = { game: game, pass: pass, diff: diff, tick: Date.now() });
      } catch (e) {
        inGame = false;
      }
    }
    // A one-tick me.ingame flicker (act change) must not mint a new id. Clear it only once
    // the host has actually dropped the game (markHosting(false)).
    if (tcp && !inGame && !_oogExtra.hosting) {
      _tcpStayId = "";
    }

    if (!charName) {
      try {
        let stats = readCharData();
        charName = (typeof Starter !== "undefined" && Starter.profileInfo && Starter.profileInfo.charName)
          || (stats && stats.charName) || "";
      } catch (e) {
        charName = "";
      }
    }

    writeJSON(filePath(myProfile, "oog"), Object.assign({}, _oogExtra, {
      profile: myProfile,
      role: Party.role,
      catchUp: Party.inCatchUp() ? Party.stuckScripts() : [],
      status: inGame ? "ingame" : "oog",
      tick: Date.now(),
      game: game,
      pass: pass,
      diff: diff,
      wantDiff: Party.myWantDiff(),
      charName: charName,
      lastGame: _lastGame.game,
      lastPass: _lastGame.pass,
      lastDiff: _lastGame.diff,
      lastGameTick: _lastGame.tick,
      rejoins: _rejoins,
    }));
  };

  /**
   * Leader only - pick the difficulty for the next game.
   * @param {string} wanted - the difficulty SoloPlay picked for the leader itself
   * @returns {string}
   */
  Party.chooseDifficulty = function (wanted) {
    if (!Party.isLeader || !settings.SyncDifficulty) return wanted;
    let best = rank(wanted);
    let reason = "";

    for (let f of members) {
      if (f === myProfile) continue;
      let info = Party.readOog(f);
      if (!fresh(info, settings.StaleAfter)) continue;
      let r = rank(info.wantDiff);
      if (r < best) {
        best = r;
        reason = f + " still needs " + DIFFS[r];
      }
    }

    if (!reason) return wanted;
    log("Making a " + DIFFS[best] + " game instead of " + normDiff(wanted) + " because " + reason, true);
    return DIFFS[best];
  };

  /** in-memory (per entry script) list of games we failed to join */
  const joinFails = {};

  /**
   * Out of game: we were hosting a game and got thrown out of it (chicken, death, disconnect) while the rest of
   * the party is still in it, waiting for us. Go back into THAT game (as its host) instead of making a new one.
   * @returns {{ game: string, pass: string, diff: string } | null}
   */
  Party.rejoinTarget = function () {
    if (!enabled || !settings.HostRejoinWait || inGameNow()) return null;
    loadLastGame();
    if (!_lastGame.game || Date.now() - _lastGame.tick > Time.seconds(settings.HostRejoinWait + 30)) return null;
    if ((joinFails[lc(_lastGame.game)] || 0) >= 2) return null;
    if ((_rejoins[lc(_lastGame.game)] || 0) >= 3) return null;
    try {
      if (me.diedHardcore) return null;
    } catch (e) {
      // ignore
    }
    let g = Party.readGameFile(myProfile);
    // we have to have been leading it, and not have ended it on purpose
    if (!g || g.role !== "leader" || lc(g.game || "") !== lc(_lastGame.game)) return null;
    if (["end", "left", "gone"].includes(g.phase) || (g.finishedGame && lc(g.finishedGame) === lc(g.game))) return null;
    // somebody is still in there waiting for us
    let waiting = members.some(function (m) {
      if (m === myProfile) return false;
      let o = Party.readOog(m);
      return !!o && fresh(o, 20) && o.status === "ingame" && lc(o.game || "") === lc(_lastGame.game);
    });
    return waiting ? { game: _lastGame.game, pass: _lastGame.pass, diff: _lastGame.diff } : null;
  };

  /** @param {string} game - we're clicking join on our old game again */
  Party.noteRejoin = function (game) {
    let key = lc(game);
    let keep = {};
    keep[key] = (_rejoins[key] || 0) + 1;
    _rejoins = keep; // only the current game matters
    Party.oogHeartbeat(true);
  };

  /**
   * Follower only - work out which game to join.
   * @returns {{ game?: string, pass?: string, diff?: string, wait?: string }}
   */
  Party.getJoinTarget = function () {
    let leader = Party.hostProfile();
    let info = Party.readOog(leader);
    // whoever we think should host isn't, but another member is hosting a game - go there
    if (!(info && fresh(info, 20) && info.status === "ingame" && info.hosting)) {
      for (let m of members) {
        if (m === myProfile || m === leader) continue;
        let other = Party.readOog(m);
        if (other && fresh(other, 20) && other.status === "ingame" && other.hosting && other.game) {
          leader = m;
          info = other;
          break;
        }
      }
    }

    if (!info || !fresh(info, 20)) {
      return { wait: "Waiting for leader " + leader + " to come online" };
    }
    if (info.status !== "ingame" || !info.game) {
      return { wait: "Waiting for leader " + leader + " to make a game" };
    }

    // don't go back into a game we already finished
    let mine = Party.readGameFile(myProfile);
    if (mine && mine.finishedGame && lc(mine.finishedGame) === lc(info.game)) {
      return { wait: "Waiting for leader's next game" };
    }

    if ((joinFails[lc(info.game)] || 0) >= 3) {
      return { wait: "Couldn't join " + info.game + ", waiting for leader's next game" };
    }

    let want = Party.myWantDiff();
    if (settings.SyncDifficulty && info.diff && rank(info.diff) > rank(want)) {
      return { wait: "Leader is in " + info.diff + " but we need " + want + ", waiting for next game" };
    }

    return { game: info.game, pass: info.pass || "", diff: info.diff };
  };

  /** @param {string} game */
  Party.joinFailed = function (game) {
    let key = lc(game);
    joinFails[key] = (joinFails[key] || 0) + 1;
    return joinFails[key];
  };

  /** Print warnings for setups that can't work */
  Party.validate = function () {
    if (!enabled) return true;
    let ok = true;
    let myPrefix = myProfile.split("-")[0];

    for (let p of members) {
      if (p.split("-")[0] !== myPrefix) {
        log(
          "WARNING: " + p + " has a different mode prefix than " + myProfile
          + " (" + p.split("-")[0].toUpperCase() + " vs " + myPrefix.toUpperCase() + ")."
          + " Ladder/non-ladder, hardcore/softcore and classic/expansion chars can't play in the same game.",
          true
        );
        ok = false;
      }
    }

    if (tcpIpProfile()) {
      let mode = Profile().type === sdk.game.profiletype.TcpIpHost ? "Host TCP/IP" : "Join TCP/IP";
      log(
        "TCP/IP mode: HostRotation " + (tcpRotationForced ? "forced off" : "is off")
        + " (D2BotNG Mode is fixed per profile). This profile is " + mode
        + ". Followers use HostIP " + (settings.HostIP || "127.0.0.1") + ".",
        true
      );
      if (Profile().type === sdk.game.profiletype.TcpIpJoin && myProfile === configuredLeader) {
        log(
          "WARNING: the Groups leader is Join TCP/IP, so it cannot host. "
          + "Set that profile's D2BotNG Mode to Host TCP/IP.",
          true
        );
        ok = false;
      }
      if (Profile().type === sdk.game.profiletype.TcpIpHost && myProfile !== configuredLeader) {
        log(
          "WARNING: this profile is Host TCP/IP but it is not the Groups leader. "
          + "HostRotation is off, so only the Groups leader hosts.",
          true
        );
        ok = false;
      }
    }

    log(
      "Party mode ON - role: " + Party.role + " | host: " + Party.hostProfile()
      + " | configured leader: " + configuredLeader + " | members: " + members.join(", ")
      + (settings.HostRotation ? " | host rotation on (furthest behind hosts)" : ""),
      true
    );
    return ok;
  };

  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
  // In game side - everything below is only called from the SoloPlay.js main thread
  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //

  /** our in-game state, written to <profile>.game.json */
  Party.state = {
    profile: myProfile,
    role: role,
    ready: false,
    // leader control fields
    step: 0,
    phase: "",
    script: "",
    needers: [],
    pass: 1,
    from: 0,
    list: [],
    // member reply fields
    needsStep: 0,
    needs: [],
    retry: [],
    doneStep: 0,
    running: "",
    finishedGame: "",
    /** @type {{ step: number, area: number, ready: boolean, failed: boolean } | null} */
    taxi: null,
  };

  let _lastGameWrite = 0;
  // ---------- town trips, regroup and Battle Orders ----------
  /** last place we stood outside town */
  let _lastField = null;
  /** set while we're in town after coming from the field - where our portal back is */
  let _townTrip = null;
  /** leader: regroup after coming out of town */
  let _gather = null;
  let _gatherCount = 0;
  /** when we last came out of town - a portal made before this is gone if we came back through it */
  let _leftTownAt = 0;
  let _inTownSeen = false;
  let _enteredTownAt = 0;
  /** who we're helping right now - published so the runner knows who to wait for */
  let _helping = { profile: "", tick: 0 };
  /** inside assistTick (can be a long walk) - our "helping" stays fresh the whole time */
  let _inAssist = 0;

  /** published in our game file every heartbeat */
  const trackTownTrip = function () {
    try {
      if (!me.inTown) {
        if (_inTownSeen) {
          _inTownSeen = false;
          // left town some way our hooks didn't see - heartbeat is up to a second late, so back-date it
          _leftTownAt < _enteredTownAt && (_leftTownAt = Date.now() - 1000);
        }
        _townTrip = null;
        _lastField = { area: me.area, x: me.x, y: me.y, tick: Date.now() };
        return null;
      }
      if (!_inTownSeen) {
        _inTownSeen = true;
        _enteredTownAt = Date.now();
      }
      if (!_townTrip && _lastField && Date.now() - _lastField.tick < 15000) {
        let tripName = "";
        try {
          tripName = getAreaName(_lastField.area);
        } catch (e) {
          tripName = "";
        }
        _townTrip = { area: _lastField.area, x: _lastField.x, y: _lastField.y, tick: Date.now(), areaName: tripName };
      }
      return _townTrip;
    } catch (e) {
      return null;
    }
  };

  let _hasBO = { tick: 0, value: false };
  const hasBO = function () {
    if (Date.now() - _hasBO.tick > 30000) {
      try {
        _hasBO = { tick: Date.now(), value: me.getSkill(sdk.skills.BattleOrders, sdk.skills.subindex.SoftPoints) > 0 };
      } catch (e) {
        _hasBO = { tick: Date.now(), value: false };
      }
    }
    return _hasBO.value;
  };
  const haveBOState = function () {
    try {
      return !!me.getState(sdk.states.BattleOrders);
    } catch (e) {
      return false;
    }
  };

  let _canTele = { tick: 0, value: false };
  /** can we teleport (cached, it's checked every heartbeat) */
  const canTele = function () {
    if (Date.now() - _canTele.tick > 10000) {
      try {
        _canTele = { tick: Date.now(), value: !!Pather.canTeleport() && !Config.NoTele };
      } catch (e) {
        _canTele = { tick: Date.now(), value: false };
      }
    }
    return _canTele.value;
  };
  /** @type {{ gid: number, classid: number, x: number, y: number, area: number, tick: number } | null} */
  let _target = null;
  /** our last blocked move (see Party.noteBlocked) */
  let _blocked = null;
  /** last overhead message (shown on the Party Dashboard) */
  let _lastSay = null;

  /** extra live info for the Party Dashboard - never allowed to break the party file */
  const dashInfo = function () {
    const safe = function (fn, fallback) {
      try {
        let v = fn();
        return v === undefined ? fallback : v;
      } catch (e) {
        return fallback;
      }
    };
    return {
      areaName: safe(function () {
        return getAreaName(me.area);
      }, ""),
      act: safe(function () {
        return me.act;
      }, 0),
      cls: safe(function () {
        return me.classid;
      }, -1),
      hp: safe(function () {
        return me.hpPercent;
      }, 0),
      mp: safe(function () {
        return me.mpPercent;
      }, 0),
      gold: safe(function () {
        return me.gold;
      }, 0),
      xp: safe(function () {
        return typeof Experience !== "undefined" ? Number(Experience.progress()) || 0 : 0;
      }, 0),
      gameSecs: safe(function () {
        return Math.max(0, Math.round((getTickCount() - me.gamestarttime) / 1000));
      }, 0),
      // gear numbers for the group's goals (see Settings/PartyGoals.json and party_status.py)
      gear: safe(function () {
        let enigma = false;
        try {
          me.getItemsEx().forEach(function (i) {
            if (i.isEquipped && !enigma && i.runeword && /enigma/i.test(String(i.fname || ""))) enigma = true;
          });
        } catch (e) {
          enigma = false;
        }
        return {
          fire: me.fireRes, cold: me.coldRes, light: me.lightRes, poison: me.poisonRes,
          hpmax: me.hpmax, mpmax: me.mpmax,
          fcr: me.getStat(sdk.stats.FCR), fhr: me.getStat(sdk.stats.FHR),
          mf: me.getStat(sdk.stats.MagicBonus), enigma: enigma,
          str: me.getStat(sdk.stats.Strength), dex: me.getStat(sdk.stats.Dexterity),
        };
      }, null),
      quests: Party.questSnapshot(),
      say: _lastSay,
    };
  };

  Party.writeGame = function () {
    if (!enabled) return false;
    _lastGameWrite = Date.now();
    let live = {};
    try {
      live = {
        tick: Date.now(),
        game: currentGameId(),
        charName: me.name,
        area: me.area,
        x: me.x,
        y: me.y,
        inTown: me.inTown,
        level: me.charlvl,
        diff: DIFFS[me.diff] || "",
        dead: !!me.dead,
        target: (_target && Date.now() - _target.tick < 3000) ? _target : null,
        blocked: (_blocked && Date.now() - _blocked.tick < 3000) ? _blocked : null,
        canTele: canTele(),
        progress: myProgress(),
        townTrip: trackTownTrip(),
        gather: _gather ? { id: _gather.id, area: _gather.area } : null,
        helping: _helping.profile && (_inAssist || Date.now() - _helping.tick < 15000) ? _helping.profile : "",
        helpTick: _inAssist ? Date.now() : _helping.tick,
        // our meeting point: where our (one) town portal is standing
        rally: (_myPortal && _myPortal.tick > _leftTownAt) ? { area: _myPortal.area, owner: me.name, tick: _myPortal.tick } : null,
        hasBO: hasBO(),
        bo: haveBOState(),
      };
    } catch (e) {
      live = { tick: Date.now() };
    }
    live = Object.assign(live, dashInfo());
    try {
      live.rushNeeds = rushNeeds();
      live.sayTracked = _sayTracked;
      live.said = _said.length && Date.now() - _said[_said.length - 1].tick < Time.minutes(5) ? _said.slice(-12) : [];
    } catch (e) {
      // ignore
    }
    return writeJSON(filePath(myProfile, "game"), Object.assign({}, Party.state, live));
  };

  /**
   * Remember the monster we are attacking so the rest of the party can focus it.
   * Monster gids are the same for every player in the game.
   * @param {Monster} unit
   */
  /**
   * Our own move keeps failing (SoloPlay's Pather.move retry) - tell the party, so helpers standing in our way
   * (narrow walkways, temple doors) step aside.
   * @param {{x: number, y: number}} dest - where we're trying to get to
   */
  Party.noteBlocked = function (dest) {
    try {
      // only the one running its own script - helpers bumping into each other doesn't need a reshuffle
      if (!enabled || !_leaderBusy || !dest || me.inTown) return;
      let fresh = !_blocked || Date.now() - _blocked.tick > 1500;
      _blocked = { x: me.x, y: me.y, tx: dest.x, ty: dest.y, area: me.area, tick: Date.now() };
      fresh && Date.now() - _lastGameWrite > 250 && Party.writeGame();
    } catch (e) {
      // ignore
    }
  };

  Party.noteTarget = function (unit) {
    try {
      if (!unit || !unit.gid) return;
      let changed = !_target || _target.gid !== unit.gid;
      _target = { gid: unit.gid, classid: unit.classid, x: unit.x, y: unit.y, area: me.area, tick: Date.now() };
      // publish a new target right away (throttled) so helpers switch quickly
      if (changed && Date.now() - _lastGameWrite > 250) {
        Party.writeGame();
      }
    } catch (e) {
      // ignore
    }
  };

  /**
   * Member's in-game state, only if they are in OUR game and checked in recently
   * @param {string} profile
   */
  Party.readGame = function (profile) {
    let info = Party.readGameFile(profile);
    if (!info || !fresh(info, 90) || !sameGame(info.game)) return null;
    return info;
  };

  /** @param {string} profile */
  Party.charNameOf = function (profile) {
    let info = Party.readGameFile(profile);
    if (info && info.charName && sameGame(info.game)) return info.charName;
    let oog = Party.readOog(profile);
    return (oog && oog.charName) || "";
  };

  /**
   * Is the profile's character actually in our game right now (party roster)
   * @param {string} profile
   */
  Party.inGame = function (profile) {
    if (profile === myProfile) return true;
    let name = Party.charNameOf(profile);
    if (!name) return false;
    try {
      return !!Misc.findPlayer(name);
    } catch (e) {
      return false;
    }
  };

  /**
   * Is the profile's character in OUR in-game party (not just in the game)
   * @param {string} profile
   */
  Party.inMyParty = function (profile) {
    let name = Party.charNameOf(profile);
    if (!name) return false;
    try {
      return !!Misc.inMyParty(name);
    } catch (e) {
      return false;
    }
  };

  /** followers that are in our game and have started their party loop */
  Party.activeFollowers = function () {
    return followers.filter(function (f) {
      let info = Party.readGame(f);
      return !!info && info.ready && Party.inGame(f);
    });
  };

  /** keep ToolsThread from ending the game on maxgametime while the party is working, up to MaxGameMinutes */
  Party.keepAlive = function () {
    try {
      const cap = Time.minutes(settings.MaxGameMinutes);
      const elapsed = getTickCount() - me.gamestarttime;
      if (elapsed > cap) return false;
      const want = Math.min(elapsed + Time.minutes(10), cap);
      if (me.maxgametime < want) {
        me.maxgametime = want;
      }
    } catch (e) {
      // ignore
    }
    return true;
  };

  /**
   * Scripts this member still wants to run, from a point in the list
   * @param {string[]} list
   * @param {number} from
   * @param {number} pass - 1 = normal pass, 2 = retry pass (only scripts that asked to be retried)
   */
  const doneThisPass = new Set();
  let currentPass = 1;

  const computeNeeds = function (list, from, pass) {
    const out = [];
    if (pass !== currentPass) {
      currentPass = pass;
      doneThisPass.clear();
    }

    const never = (function () {
      const m = settings.ProfileSkip || {};
      for (let k in m) {
        if (m.hasOwnProperty(k) && lc(k) === myProfile) return Array.isArray(m[k]) ? m[k] : [m[k]];
      }
      return [];
    })();
    for (let i = Math.max(0, from || 0); i < list.length; i++) {
      const script = list[i];
      if (doneThisPass.has(script)) continue;
      if (never.includes(script)) continue;
      if (pass > 1 && !SoloIndex.retryList.includes(script)) continue;
      const entry = SoloIndex.index[script];
      if (!entry || typeof entry.shouldRun !== "function") continue;
      try {
        entry.shouldRun() && out.push(script);
      } catch (e) {
        console.warn("Party :: shouldRun failed for " + script + " - " + (e.message || e));
      }
    }

    return out;
  };

  /**
   * Run one SoloPlay script ourselves (same bookkeeping as the normal Loader.run loop)
   * @param {string} script
   * @returns {string} "ran" | "skipped" | "endrun" | "error"
   */
  const runMine = function (script) {
    let result = "error";
    _scriptName = script;
    _scriptStep = Party.state.step || _scriptStep;
    Party.blockQuestPickup = false;
    Party.state.running = script;
    Party.writeGame();
    // anyone running their own script is the runner: puts portals down and waits for whoever helps them
    _leaderBusy = true;
    _regroupedAt = {};

    // we're the taxi standing where this script is going (see taxiRun): the loader would send us to town first
    let addedSkip = false;
    try {
      const t = _taxiLanded;
      if (t && t.self && t.step === _scriptStep && me.inArea(t.area) && Array.isArray(Loader.skipTown)
        && !Loader.skipTown.includes(script)) {
        Loader.skipTown.push(script);
        addedSkip = true;
      }
    } catch (e) {
      addedSkip = false;
    }

    try {
      result = Loader.runIndexedScript(script, SoloIndex.scripts.indexOf(script));
    } catch (e) {
      console.error(e);
      result = "error";
    } finally {
      if (addedSkip) {
        let at = Loader.skipTown.indexOf(script);
        at > -1 && Loader.skipTown.splice(at, 1);
      }
      _scriptName = "";
      _leaderBusy = false;
      doneThisPass.add(script);
      Party.state.running = "";
      Party.writeGame();
    }

    log(me.name + " :: " + script + " -> " + result);
    return result;
  };

  /**
   * Quests where, once a party member did the work, all that's left is talking to an NPC.
   * (Quests that need our own quest item - malus, staff, cube... - aren't here, those run the full script.)
   */
  const rewardTalks = {
    den: { quest: "DenofEvil", npc: "akara", act: 1 },
    bloodraven: { quest: "SistersBurialGrounds", npc: "kashya", act: 1 },
    tristram: { quest: "TheSearchForCain", npc: "akara", act: 1 },
    radament: { quest: "RadamentsLair", npc: "atma", act: 2 },
    izual: { quest: "TheFallenAngel", npc: "tyrael", act: 4 },
  };

  /**
   * If a party member already completed this script's quest for us, just go collect the reward.
   * @param {string} script
   * @returns {boolean} true if we talked to the npc
   */
  /**
   * Duriel: being there for the kill isn't enough - the quest (and the way to act 3) needs Tyrael in the chamber
   * behind the lair and then Jerhyn. Without this a member who followed the leader in was left behind in act 2.
   * @returns {boolean} true if we did something
   */
  const finishDuriel = function () {
    try {
      const id = sdk.quest.id.TheSevenTombs;
      if (Misc.checkQuest(id, sdk.quest.states.Completed)) return false;
      if (!Misc.checkQuest(id, 3)) {
        // back into the lair through a party portal if we already left
        !me.inArea(sdk.areas.DurielsLair) && me.inTown && Pather.usePortal(sdk.areas.DurielsLair, null);
        if (!me.inArea(sdk.areas.DurielsLair)) return false;
        let dury = Game.getMonster(sdk.monsters.Duriel);
        if (dury && !dury.dead) return false;
        me.overhead("Party: talking to Tyrael");
        Quest.tyraelTomb();
      }
      for (let i = 0; i < 3 && Misc.checkQuest(id, 3) && !Misc.checkQuest(id, 4); i++) {
        Town.goToTown(2);
        Town.move("palace");
        Town.npcInteract("jerhyn");
        me.cancel();
        delay(500);
      }
      log(me.name + " finished the Duriel quest (Tyrael, Jerhyn)", true);
      return true;
    } catch (e) {
      console.warn("Party :: finishing the Duriel quest failed - " + (e.message || e));
      me.cancel();
      return false;
    }
  };

  /**
   * Andariel: the kill gives the whole party the quest, but act 2 only opens for us (me.andariel = the "able to go to
   * act II" quest) once WE take Warriv's boat. The leader's andariel script does that at its end; a follower that just
   * stuck to the leader never does, so it reads as "andariel not done", misses it twice and is sent off to solo
   * games (starting over at the countess). The party already has the quest here - just take the boat too.
   * @returns {boolean} true if we went to act 2
   */
  const finishAndariel = function () {
    try {
      if (me.andariel) return false;
      const id = sdk.quest.id.SistersToTheSlaughter;
      const ready = Misc.checkQuest(id, sdk.quest.states.Completed)
        || Misc.checkQuest(id, sdk.quest.states.ReqComplete)
        || Misc.checkQuest(id, sdk.quest.states.PartyMemberComplete);
      if (!ready) return false;

      me.overhead("Party: taking Warriv to act 2");
      Town.goToTown(1);
      if (!Pather.changeAct(2)) return false;
      log(me.name + " finished the Andariel quest (took Warriv to act 2)", true);
      return true;
    } catch (e) {
      console.warn("Party :: finishing the Andariel quest failed - " + (e.message || e));
      me.cancel();
      return false;
    }
  };

  const collectReward = function (script) {
    if (script === "duriel") return finishDuriel();
    if (script === "andariel") return finishAndariel();
    let info = rewardTalks[script];
    if (!info) return false;
    try {
      let id = sdk.quest.id[info.quest];
      if (id === undefined) return false;
      if (Misc.checkQuest(id, sdk.quest.states.Completed)) return false;
      let ready = Misc.checkQuest(id, sdk.quest.states.ReqComplete)
        || Misc.checkQuest(id, sdk.quest.states.PartyMemberComplete);
      if (!ready || !me.accessToAct(info.act)) return false;

      me.overhead("Party: collecting " + script + " reward from " + info.npc);
      Town.goToTown(info.act);
      Town.npcInteract(info.npc);
      me.cancel();
      delay(500);
      if (script === "radament") {
        // the book is what the quest is for (skill points) - the script reads it right after talking to atma
        let book = me.getItem(sdk.items.quest.BookofSkill);
        if (book) {
          book.isInStash && Town.openStash() && delay(300);
          book.use() && delay(500);
          typeof AutoSkill !== "undefined" && AutoSkill.init(Config.AutoSkill.Build, Config.AutoSkill.Save);
        }
      }
      log(me.name + " collected " + script + " reward from " + info.npc);
      return true;
    } catch (e) {
      console.warn("Party :: reward talk for " + script + " failed - " + (e.message || e));
      me.cancel();
      return false;
    }
  };

  /** does SoloPlay still want this script for us */
  const stillNeeds = function (script) {
    let entry = SoloIndex.index[script];
    try {
      return !!entry && entry.shouldRun();
    } catch (e) {
      return false;
    }
  };

  /** quest scripts whose failure is worth catching up on (not farming/leveling runs that always "need" to run) */
  /** quests that are a boss kill: once the party killed it, the boss is gone for the rest of the game */
  const bossQuests = [
    "bloodraven", "countess", "smith", "andariel", "radament", "summoner", "duriel", "mephisto",
    "izual", "diablo", "shenk", "ancients", "baal",
  ];

  const questScripts = [
    "den", "bloodraven", "tristram", "countess", "smith", "andariel", "cube", "radament", "amulet", "staff",
    "summoner", "tombs", "duriel", "lamessen", "eye", "heart", "brain", "travincal", "mephisto", "izual",
    "hellforge", "diablo", "shenk", "savebarby", "anya", "ancients", "baal",
  ];

  /**
   * Quest-complete flag (me.<flag>) for each quest script. SoloPlay's shouldRun() keeps saying "yes" for
   * scripts it also farms for exp (mephisto, diablo, baal, andariel...), so that can't tell us the quest is done.
   */
  const questFlags = {
    den: "den", bloodraven: "bloodraven", tristram: "cain", countess: "countess", smith: "smith",
    andariel: "andariel", radament: "radament", summoner: "summoner", duriel: "duriel", lamessen: "lamessen",
    travincal: "travincal", mephisto: "mephisto", izual: "izual", hellforge: "hellforge", diablo: "diablo",
    shenk: "shenk", savebarby: "savebarby", anya: "anya", ancients: "ancients", baal: "baal",
  };

  /**
   * Is this script's quest still not done for us?
   * Quests with a flag use the flag; item quests without one (cube, amulet, staff, khalim parts) use shouldRun;
   * pure farming/leveling runs never count as "not done".
   * @param {string} script
   */
  let _giveUpCache = { tick: 0, list: [] };
  const gaveUp = function (script) {
    try {
      if (Date.now() - _giveUpCache.tick > 5000) _giveUpCache = { tick: Date.now(), list: Party.readStuck().giveUp };
      return _giveUpCache.list.indexOf(script + "@" + me.diff) > -1;
    } catch (e) {
      return false;
    }
  };

  const questNotDone = function (script) {
    if (gaveUp(script)) return false;
    let flag = questFlags[script];
    if (flag) {
      try {
        if (typeof me[flag] === "boolean") return !me[flag];
      } catch (e) {
        // fall through
      }
    }
    if (questScripts.includes(script) && !flag) return stillNeeds(script);
    return false;
  };

  /**
   * questNotDone, but asks the server for fresh quest state first and gives it a few seconds: right after a kill
   * the cached state still says "not done".
   * @param {string} script
   */
  const questStillNotDone = function (script) {
    for (let i = 0; i < 6; i++) {
      if (!questNotDone(script)) return false;
      try {
        typeof Packet !== "undefined" && typeof Packet.questRefresh === "function" && Packet.questRefresh();
      } catch (e) {
        // ignore
      }
      delay(1000);
    }
    return questNotDone(script);
  };

  /**
   * Follower: after we ran a quest script ourselves in a party game, remember if it still isn't done.
   * Enough failures in a row puts us in catch-up mode (solo games) from the next game on.
   * @param {string} script
   */
  const noteAttempt = function (script) {
    if (!isFollower || !questScripts.includes(script)) return;
    let data = Party.readStuck();
    let notDone = questStillNotDone(script);
    // we killed it but the script's own "talk to the npc" step ran on stale quest state (it only talks when the
    // state already says ready) - go and collect the reward now, then look again
    if (notDone && rewardTalks[script] && collectReward(script)) {
      notDone = questStillNotDone(script);
    }
    if (notDone) {
      // the host already fought (and went down in) this one earlier in this game: the boss was dead or half
      // dead when our turn came - not a real try
      try {
        let ls = Party.readGame(leader);
        if (ls && ls.diedIn && ls.diedIn[script]) {
          log(me.name + " :: " + script + " isn't done, but the host went down in it earlier this game - not counted", true);
          return;
        }
      } catch (e) {
        // ignore
      }
      data.scripts[script] = (data.scripts[script] || 0) + 1;
      log(me.name + " failed " + script + " in a party game (" + data.scripts[script] + "/" + settings.CatchUpAfterFails + ")", true);
      if (data.scripts[script] >= settings.CatchUpAfterFails) {
        log(me.name + " will play solo games to catch up on " + script + ", then rejoin the party", true);
      }
    } else if (data.scripts[script]) {
      delete data.scripts[script];
    } else {
      return;
    }
    writeStuck(data);
  };

  /**
   * Call at the end of a solo catch-up game (SoloPlay.js). Clears quests that are done now and
   * sends us back to the party when nothing is left (or we've tried too many games).
   */
  /**
   * A solo catch-up game is starting. Solo games used to be counted only when they ended cleanly - in Hell they
   * end in a chicken, so a member could play alone for hours. Now: at most MaxCatchUpGames (2 in Hell) or
   * 45 minutes, then back to the party whatever happened.
   * @returns {boolean} true when the catch-up is over and we should leave this game for the party's
   */
  /** the quests still stuck when catch-up ends: add them to the give-up list (this difficulty) so it doesn't start over */
  const giveUpList = function (data) {
    let list = data.giveUp.slice();
    Object.keys(data.scripts).forEach(function (s) {
      let key = s + "@" + me.diff;
      if (data.scripts[s] >= settings.CatchUpAfterFails && list.indexOf(key) === -1) {
        list.push(key);
        log(me.name + " gives up on " + s + " for this difficulty - it won't send us off to solo games again", true);
      }
    });
    _giveUpCache = { tick: 0, list: [] };
    return list;
  };

  Party.catchUpGameStarted = function () {
    try {
      let data = Party.readStuck();
      if (!Object.keys(data.scripts).length) return false;
      if (data.soloGame === currentGameId()) return false; // our scripts restarting inside the same game
      data.soloGame = currentGameId();
      data.soloStarted += 1;
      !data.soloSince && (data.soloSince = Date.now());
      const limit = me.diff === sdk.difficulty.Hell ? Math.min(2, settings.MaxCatchUpGames) : settings.MaxCatchUpGames;
      if (data.soloStarted > limit || Date.now() - data.soloSince > Time.minutes(45)) {
        log(me.name + " played " + (data.soloStarted - 1) + " solo catch-up games without finishing "
          + Object.keys(data.scripts).join(", ") + " - back to the party", true);
        writeStuck({ scripts: {}, catchUpGames: 0, avoid: data.avoid, giveUp: giveUpList(data) });
        _catchUpCache = { tick: 0, value: false };
        return true;
      }
      log(me.name + " solo catch-up game " + data.soloStarted + "/" + limit + " for " + Object.keys(data.scripts).join(", "), true);
      writeStuck(data);
    } catch (e) {
      // ignore
    }
    return false;
  };

  /**
   * Solo catch-up game: called after every script. A solo game runs the whole script list and every script
   * stretches the game time, so it could go on for 2+ hours. Once we've had our go at a script we're stuck on
   * (or 30 minutes passed) the game is over - afterCatchUpGame() counts it and we go back to the party.
   * @param {string} script the script that just finished
   * @returns {boolean}
   */
  Party.catchUpShouldEnd = function (script) {
    try {
      if (!Party.inCatchUp()) return false;
      if (Party.stuckScripts().indexOf(script) > -1) return true;
      return getTickCount() - me.gamestarttime > 30 * 60 * 1000;
    } catch (e) {
      return false;
    }
  };

  Party.afterCatchUpGame = function () {
    if (!enabled || isLeader) return;
    let data = Party.readStuck();
    let before = Object.keys(data.scripts);
    if (!before.length) return;

    data.catchUpGames += 1;
    before.forEach(function (script) {
      if (!(questScripts.includes(script) ? questNotDone(script) : (Array.isArray(settings.SoloQuests) && settings.SoloQuests.includes(script) && stillNeeds(script)))) {
        delete data.scripts[script];
        log(me.name + " caught up on " + script, true);
      }
    });

    let left = Object.keys(data.scripts).filter(function (s) {
      return data.scripts[s] >= settings.CatchUpAfterFails;
    });
    if (!left.length) {
      log(me.name + " is caught up - rejoining the party next game", true);
      data = { scripts: {}, catchUpGames: 0, avoid: data.avoid, giveUp: data.giveUp };
    } else if (data.catchUpGames >= settings.MaxCatchUpGames) {
      log(me.name + " still stuck on " + left.join(", ") + " after " + data.catchUpGames + " solo games - rejoining the party anyway", true);
      data = { scripts: {}, catchUpGames: 0, avoid: data.avoid, giveUp: giveUpList(data) };
    } else {
      log(me.name + " still catching up on " + left.join(", ") + " (solo game " + data.catchUpGames + "/" + settings.MaxCatchUpGames + ")", true);
    }
    writeStuck(data);
  };

  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
  // Taxi - a follower that can teleport runs ahead to the next quest area and opens a town portal,
  // everyone else waits in town and takes it instead of walking
  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //

  /** where each quest script does its work (only areas without a waypoint - those are the long walks) */
  /** @type {Record<string, number> | null} */
  let _taxiDestinations = null;
  const taxiDestinations = function () {
    if (!_taxiDestinations) {
      _taxiDestinations = {
        bloodraven: sdk.areas.BurialGrounds,
        countess: sdk.areas.TowerCellarLvl5,
        smith: sdk.areas.Barracks,
        andariel: sdk.areas.CatacombsLvl4,
        radament: sdk.areas.A2SewersLvl3,
        cube: sdk.areas.HallsoftheDeadLvl3,
        amulet: sdk.areas.ClawViperTempleLvl2,
        staff: sdk.areas.MaggotLairLvl3,
        eye: sdk.areas.SpiderCavern,
        heart: sdk.areas.A3SewersLvl2,
        brain: sdk.areas.FlayerDungeonLvl3,
        mephisto: sdk.areas.DuranceofHateLvl3,
        izual: sdk.areas.PlainsofDespair,
        diablo: sdk.areas.ChaosSanctuary,
        shenk: sdk.areas.BloodyFoothills,
        anya: sdk.areas.FrozenRiver,
        ancients: sdk.areas.ArreatSummit,
        baal: sdk.areas.ThroneofDestruction,
      };
    }
    return _taxiDestinations;
  };

  /** @param {string} script */
  Party.taxiDestination = function (script) {
    if (!settings.Taxi) return 0;
    let area = taxiDestinations()[script];
    if (!area) return 0;
    try {
      if (Pather.wpAreas.includes(area)) return 0;
    } catch (e) {
      // ignore
    }
    return area;
  };

  /** the party's taxi: first follower in game that can teleport (the leader drops its own portals) */
  Party.taxiProfile = function () {
    if (!settings.Taxi) return "";
    for (let f of followers) {
      if (f === myProfile) {
        if (canTele() && !me.dead) return f;
        continue;
      }
      let info = Party.readGame(f);
      if (info && info.ready && info.canTele && !info.dead && Party.inGame(f)) return f;
    }
    return "";
  };

  /** what we're doing right now - used by the waypoint hook to decide whether to wait for the taxi */
  let _scriptStep = 0;
  let _scriptName = "";
  /** steps we already rode the taxi for */
  const _taxiRidden = {};
  /** taxi: the areas we went through on the way to the portal spot (riders skip walking back through them) */
  let _taxiPath = null;
  /**
   * rider: we came through the taxi portal to `area` - the script's own way there (areas in `approach`) is done
   * @type {{ step: number, area: number, approach: number[], self?: boolean, choresSkipped?: boolean } | null}
   */
  let _taxiLanded = null;

  const notePath = function () {
    try {
      if (_taxiPath && me.area && !me.inTown && (!_taxiPath.length || _taxiPath[_taxiPath.length - 1] !== me.area)) _taxiPath.push(me.area);
    } catch (e) {
      // ignore
    }
  };

  /**
   * After a taxi ride the script still runs its own "get there" moves (waypoint -> clear to exit -> clear to exit...).
   * Standing at the destination, a move back toward an area on the way there is already done - skip it, or the
   * script walks all the way back (Arreat Summit -> Ancient's Way, Maggot Lair 3 -> Far Oasis...).
   * @param {number | number[]} target
   * @returns {boolean} true = skip the move, we're past it
   */
  const pastByTaxi = function (target) {
    const t = _taxiLanded;
    if (!t || t.step !== _scriptStep || !me.inArea(t.area)) return false;
    const list = Array.isArray(target) ? target : [target];
    if (!list.length) return false;
    return list.every(function (a) {
      return a === t.area || t.approach.includes(a);
    });
  };

  /**
   * Taxi: teleport to the quest area, open a portal and come back to town through it (so it stays open).
   * When the taxi runs this script itself (`stay`), it stays there instead: its portal is the meeting point, and
   * its script starts right there (no trip back to town, no second teleport down).
   * @param {number} step
   * @param {string} script
   * @param {boolean} [stay]
   */
  const taxiRun = function (step, script, stay) {
    const area = Party.taxiDestination(script);
    if (!area) return;
    const act = sdk.areas.actOf(area);
    if (!me.accessToAct(act)) return;

    Party.state.taxi = { step: step, area: area, ready: false, failed: false, since: Date.now() };
    Party.writeGame();
    me.overhead("Party: taxi to " + getAreaName(area));
    log(me.name + " teleporting ahead to " + getAreaName(area) + " for " + script);

    let ok = false;
    let path = [];
    try {
      !me.inTown && Town.goToTown();
      _taxiPath = [];
      Pather.journeyTo(area);
      notePath();
      path = _taxiPath.slice(0);
      _taxiPath = null;
      if (me.inArea(area)) {
        ok = !!Pather.makePortal(!stay && !(settings.TaxiHoldSeconds > 0));
      }
    } catch (e) {
      _taxiPath = null;
      console.warn("Party :: taxi to " + getAreaName(area) + " failed - " + (e.message || e));
    }

    if (stay && me.inArea(area)) {
      log("Taxi stays at " + getAreaName(area) + " and starts " + script + " from here", true);
      // our script's own way here (town chores, waypoint, the floors on the way) is already done
      _taxiLanded = {
        step: step, area: area, self: true,
        approach: path.filter(function (a, i) {
          return !!a && a !== area && !sdk.areas.Towns.includes(a) && path.indexOf(a) === i;
        }),
      };
    }

    // back in town through our own portal so it stays open (making a new one would close it)
    if (!stay && !me.inTown && !(settings.TaxiHoldSeconds > 0 && ok && me.inArea(area))) {
      try {
        Pather.usePortal(null, me.name) || Town.goToTown();
      } catch (e) {
        Town.goToTown();
      }
    }

    Party.state.taxi = { step: step, area: area, ready: ok, failed: !ok, path: path, readyAt: Date.now() };
    Party.writeGame();
    log(ok ? "Taxi portal is open to " + getAreaName(area) : "Taxi couldn't open a portal to " + getAreaName(area), true);
  };

  /**
   * Before a script waypoints off on its own, see if the taxi is (or will shortly be) waiting with a portal.
   * @param {number} targetArea - where the script wanted to waypoint
   * @returns {boolean} true if we went through the taxi portal instead
   */
  const rideTaxi = function (targetArea) {
    if (!settings.Taxi || !_scriptStep || _taxiRidden[_scriptStep]) return false;
    const dest = Party.taxiDestination(_scriptName);
    if (!dest || me.inArea(dest) || sdk.areas.Towns.includes(targetArea)) return false;
    const taxi = Party.taxiProfile();
    if (!taxi || taxi === myProfile) return false;
    const act = sdk.areas.actOf(dest);
    if (!me.accessToAct(act) || sdk.areas.actOf(targetArea) !== act) return false;

    _taxiRidden[_scriptStep] = true;
    const name = Party.charNameOf(taxi);
    // we already went down in this script in this game (our scripts restarted during it): the taxi's portal drops us
    // into the same spot, so don't ride it again - the normal way there (waypoint, walking, teleporting) it is
    if ((_resumeDied[_scriptName] || 0) > 0) {
      log("Not taking " + name + "'s taxi portal to " + getAreaName(dest) + " again - we went down in " + _scriptName + " earlier in this game", true);
      return false;
    }
    !me.inTown && Town.goToTown(act);
    me.act !== act && Town.goToTown(act);

    // wait for the taxi to get there
    const start = getTickCount();
    let state = null;
    while (getTickCount() - start < Time.seconds(settings.TaxiWait)) {
      let info = Party.readGame(taxi);
      state = info && info.taxi && info.taxi.step === _scriptStep ? info.taxi : null;
      if (state && (state.ready || state.failed)) break;
      if (!Party.inGame(taxi)) break;
      me.overhead("Party: waiting for " + name + "'s portal to " + getAreaName(dest));
      Party.keepAlive();
      delay(500);
    }
    if (!state || !state.ready) return false;

    try {
      Town.move("portalspot");
      let portal = Misc.poll(function () {
        return Pather.getPortal(dest, name);
      }, 6000, 250);
      if (portal && Pather.usePortal(dest, name)) {
        log(me.name + " took " + name + "'s portal to " + getAreaName(dest));
        let approach = (Array.isArray(state.path) ? state.path : []).concat([targetArea]);
        _taxiLanded = {
          step: _scriptStep, area: dest,
          approach: approach.filter(function (a, i) {
            return !!a && a !== dest && !sdk.areas.Towns.includes(a) && approach.indexOf(a) === i;
          }),
        };
        return true;
      }
    } catch (e) {
      console.warn("Party :: taxi ride failed - " + (e.message || e));
    }
    return false;
  };

  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
  // Assist - follow a party member and fight with them
  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //

  let _lastTownCheck = 0;
  let _lastChores = 0;
  /** @type {Record<number, { fails: number, tick: number }>} */
  const travelFails = {};

  const needTown = function () {
    if (getTickCount() - _lastTownCheck < Time.seconds(10)) return false;
    _lastTownCheck = getTickCount();

    try {
      if (me.needPotions()) return true;
      if (Town.checkScrolls(sdk.items.TomeofTownPortal) < 3) return true;
      if (me.needRepair().length > 0) return true;
      if (me.needMerc()) return true;
    } catch (e) {
      // ignore
    }

    return false;
  };

  let _lastFieldTownTrip = 0;

  /**
   * Leave the person we're helping to go to town? Only for things SoloPlay's own TownChicken won't fix
   * (it already handles low hp / potions). Never more than once every 3 minutes.
   */
  const needTownFromField = function () {
    if (getTickCount() - _lastFieldTownTrip < Time.minutes(3)) return false;
    try {
      if (me.needRepair().length > 0) return true;
      if (Town.checkScrolls(sdk.items.TomeofTownPortal) === 0) return true;
    } catch (e) {
      // ignore
    }
    return false;
  };

  const townChores = function (force = false) {
    if (!me.inTown) return;
    if (!force && getTickCount() - _lastChores < Time.minutes(1)) return;
    _lastChores = getTickCount();

    try {
      if (force || needTown()) {
        Town.doChores();
      }
    } catch (e) {
      console.warn("Party :: town chores failed - " + (e.message || e));
    }
  };

  /**
   * @param {number} area
   * @param {string} name - char name of who we are following (to use their portal)
   * @param {{ area: number, owner: string, tick: number } | null} [rally] - their meeting point (where their portal is)
   * @returns {boolean}
   */
  /** waiting in town for a party portal to this area since (see travelTo) */
  let _portalWait = { area: 0, since: 0 };
  /** areas we couldn't walk to from town in this game */
  const _walkFailed = {};

  const travelTo = function (area, name, rally) {
    if (_portalWait.area !== area) _portalWait = { area: area, since: 0 };
    let fail = travelFails[area];
    if (fail && fail.fails >= 3 && getTickCount() - fail.tick < Time.seconds(30)) {
      // stop hammering a route that keeps failing, wait in town for a bit
      !me.inTown && Town.goToTown();
      delay(1000);
      return false;
    }

    let ok = false;

    // Throne of Destruction -> Worldstone Chamber is a portal, not an exit: walking "next door" fails and the
    // fallback (town, waypoint to Worldstone Keep 2, walk down) took long enough to miss the Baal kill
    if (area === sdk.areas.WorldstoneChamber && me.inArea(sdk.areas.ThroneofDestruction)) {
      try {
        me.overhead("Party: taking the Worldstone portal");
        Pather.moveTo(15090, 5008);
        let portal = Misc.poll(function () {
          return Game.getObject(sdk.objects.WorldstonePortal);
        }, 3000, 200);
        portal && Pather.usePortal(null, null, portal);
        ok = me.inArea(sdk.areas.WorldstoneChamber);
        ok && console.log("ÿc8[Party]ÿc0 took the Worldstone portal to " + getAreaName(area));
      } catch (e) {
        ok = false;
      }
      if (!ok) delay(500); // portal not up yet - keep waiting by it rather than going all the way round
      return ok;
    }

    // Tal Rasha's Tomb -> Duriel's Lair is a hole in the floor (an object), not an exit: the helpers stood in the
    // tomb until a portal came up and arrived after the fight had started without them
    if (area === sdk.areas.DurielsLair && me.area >= sdk.areas.TalRashasTomb1 && me.area <= sdk.areas.TalRashasTomb7) {
      try {
        me.overhead("Party: following into Duriel's Lair");
        let hole = Game.getObject(sdk.objects.PortaltoDurielsLair);
        if (!hole) {
          Pather.moveToPreset(me.area, sdk.unittype.Object, sdk.objects.HoradricStaffHolder, 0, 0, true);
          hole = Misc.poll(function () {
            return Game.getObject(sdk.objects.PortaltoDurielsLair);
          }, 3000, 200);
        }
        hole && Pather.useUnit(sdk.unittype.Object, sdk.objects.PortaltoDurielsLair, sdk.areas.DurielsLair);
        ok = me.inArea(sdk.areas.DurielsLair);
        ok && console.log("ÿc8[Party]ÿc0 followed into " + getAreaName(area));
      } catch (e) {
        ok = false;
      }
      if (!ok) delay(500); // not open yet (staff not placed) - wait by it
      return ok;
    }

    try {
      // can we walk there from here (next door) or waypoint there?
      let nextDoor = false;
      try {
        let here = getArea(me.area);
        nextDoor = !!here && here.exits.some(function (exit) {
          return exit.target === area;
        });
      } catch (e) {
        nextDoor = false;
      }
      let haveWp = false;
      try {
        haveWp = me.haveWaypoint(area);
      } catch (e) {
        haveWp = false;
      }

      // portals open in the town of the act they lead to - that's the town we need to be in to find one
      const areaAct = sdk.areas.actOf(area);
      const canReachAct = me.accessToAct(areaAct);

      // no waypoint and not next door - go to (the right) town and use a party portal if there is one
      if (!me.inTown && !nextDoor && !haveWp) {
        me.overhead("Party: heading to town to take " + name + "'s portal");
        canReachAct ? Town.goToTown(areaAct) : Town.goToTown();
      }
      // in the wrong act's town - their portal won't be here
      if (me.inTown && canReachAct && me.act !== areaAct) {
        Town.goToTown(areaAct);
      }

      // a party portal is the quickest way if we are in town - it drops us right next to them
      if (me.inTown && me.act === areaAct) {
        // whose portal we'll take: who we're following, then the taxi, then anyone else in the party
        let owners = [name];
        let taxi = Party.taxiProfile();
        if (taxi) owners.push(taxi === myProfile ? me.name : Party.charNameOf(taxi));
        members.forEach(function (m) {
          if (m === myProfile) return;
          let n = Party.charNameOf(m);
          n && owners.push(n);
        });
        owners = owners.filter(function (n, i) {
          return !!n && owners.indexOf(n) === i;
        });
        const findOwner = function () {
          for (let n of owners) {
            if (Pather.getPortal(area, n)) return n;
          }
          return "";
        };

        // portals are only visible up close, so go stand by the portal spot and look before using the waypoint
        let owner = findOwner();
        if (!owner) {
          me.overhead("Party: looking for a portal to " + getAreaName(area));
          Town.move("portalspot");
          owner = Misc.poll(findOwner, 8000, 250) || "";
        }
        if (owner) {
          Town.move("portalspot");
          ok = Pather.usePortal(area, owner);
          ok && console.log("ÿc8[Party]ÿc0 took " + owner + "'s portal to " + getAreaName(area));
        }
        // no portal to where they are now, but their portal (meeting point) is a few areas back -
        // take it and walk the rest of the way instead of walking from town
        if (!ok && !owner && rally && rally.owner && rally.area !== area && sdk.areas.actOf(rally.area) === areaAct
          && Date.now() - rally.tick < Time.minutes(15)) {
          Town.move("portalspot");
          if (Misc.poll(function () {
            return Pather.getPortal(rally.area, rally.owner);
          }, 3000, 250) && Pather.usePortal(rally.area, rally.owner)) {
            console.log("ÿc8[Party]ÿc0 took " + rally.owner + "'s portal to " + getAreaName(rally.area) + ", walking to " + getAreaName(area));
          }
        }
      }

      // in their act's town with no portal there and no waypoint to it: walking can mean a long way round, or one
      // that's closed to us (Lut Gholein's palace before Jerhyn lets you in - two members walked into the gate for
      // 13 minutes and never saw the portal that went up meanwhile). Wait here for a portal first.
      if (!ok && me.inTown && me.act === areaAct && !haveWp && !nextDoor && !me.inArea(area)) {
        !_portalWait.since && (_portalWait.since = getTickCount());
        if (getTickCount() - _portalWait.since < Time.seconds(settings.PortalWait)) {
          me.overhead("Party: waiting in town for a portal to " + getAreaName(area));
          Town.move("portalspot");
          delay(1000);
          return false;
        }
      }

      // an act we haven't unlocked: there is no way there. Wait in town (trying anyway blocked the leader for
      // minutes at a time, walking into a wall)
      if (!ok && !canReachAct && !me.inArea(area)) {
        me.overhead("Party: can't go to act " + areaAct + " yet - waiting in town");
        !me.inTown && Town.goToTown();
        delay(1000);
        return false;
      }
      // walking there already failed in this game (closed route, or a place you only reach by portal like the
      // Arcane Sanctuary): only a party portal will do - wait for it in town
      if (!ok && _walkFailed[area] && getTickCount() - _walkFailed[area] < Time.minutes(3) && !haveWp && !me.inArea(area)) {
        (!me.inTown || me.act !== areaAct) && Town.goToTown(areaAct);
        me.overhead("Party: waiting in town for a portal to " + getAreaName(area));
        Town.move("portalspot");
        delay(1000);
        return false;
      }

      if (!ok && !me.inArea(area)) {
        const noWp = !haveWp;
        try {
          Pather.journeyTo(area);
        } finally {
          if (noWp && !me.inArea(area)) {
            _walkFailed[area] = getTickCount();
            log("Can't walk to " + getAreaName(area) + " - waiting in town for a portal for a few minutes", true);
          }
        }
      }
    } catch (e) {
      console.warn("Party :: travel to " + getAreaName(area) + " failed - " + (e.message || e));
    }
    me.inArea(area) && (_portalWait = { area: 0, since: 0 });

    ok = me.inArea(area);

    if (ok) {
      delete travelFails[area];
    } else {
      fail = travelFails[area] || { fails: 0, tick: 0 };
      fail.fails += 1;
      fail.tick = getTickCount();
      travelFails[area] = fail;
    }

    return ok;
  };

  /**
   * Attack the monster the member we're helping is attacking, for a short burst.
   * @param {string} profile
   * @param {string} name - their char name
   * @returns {boolean} true if we attacked something
   */
  let _lastBOGather = 0;
  /** life we last saw while holding at a portal */
  let _holdWatch = null;
  /** make way: the blocked move we already stepped aside for, and until when we stay back */
  let _madeWayFor = 0;
  let _makeWayUntil = 0;

  /**
   * Step to a spot behind the one we're helping (away from where they're trying to go) and stay back a moment.
   * @param {number} lx - their x
   * @param {number} ly - their y
   * @param {{tx: number, ty: number}} blocked - where they're trying to get to
   */
  const makeWay = function (lx, ly, blocked, name) {
    let dx = lx - blocked.tx, dy = ly - blocked.ty;
    let len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1) {
      // no direction - just get off their spot
      dx = me.x - lx; dy = me.y - ly; len = Math.sqrt(dx * dx + dy * dy) || 1;
    }
    dx /= len; dy /= len;
    // each helper takes its own angle so we don't all pile onto the same spot
    const slot = Math.max(0, followers.indexOf(myProfile));
    const angles = [0, 0.6, -0.6, 1.1, -1.1, 1.6, -1.6];
    const first = slot % 3;
    const order = angles.slice(first).concat(angles.slice(0, first));
    for (let a of order) {
      for (let dist of [7, 5, 10]) {
        let x = Math.round(lx + (dx * Math.cos(a) - dy * Math.sin(a)) * dist);
        let y = Math.round(ly + (dx * Math.sin(a) + dy * Math.cos(a)) * dist);
        try {
          if (typeof Attack.validSpot === "function" && !Attack.validSpot(x, y)) continue;
          me.overhead("Party: making way for " + (name || "the leader"));
          Pather.moveTo(x, y, 2);
          _makeWayUntil = getTickCount() + Time.seconds(4);
          return true;
        } catch (e) {
          // try the next spot
        }
      }
    }
    _makeWayUntil = getTickCount() + Time.seconds(2);
    return false;
  };

  /** leader targets we couldn't get into position for: gid -> retry after (ms) */
  const _unreachable = {};

  const focusFire = function (profile, name) {
    const start = getTickCount();
    let attacked = false;
    let fails = 0;

    while (getTickCount() - start < Time.seconds(4)) {
      let info = Party.readGameFile(profile);
      let t = info && sameGame(info.game) ? info.target : null;
      if (!t || !t.gid || Date.now() - t.tick > 3000 || t.area !== me.area) break;

      if (_unreachable[t.gid] && Date.now() < _unreachable[t.gid]) break;
      let mon = Game.getMonster(-1, -1, t.gid);
      if (!mon || mon.dead || !mon.attackable) break;
      // too far from the person we're helping - probably a stale target, go to them instead
      let them = Misc.getPlayerUnit(name);
      if (them && getDistance(them, mon) > 35) break;
      if (typeof Attack.canAttack === "function" && !Attack.canAttack(mon)) break;

      try {
        Party.noteTarget(mon);
        let result = ClassAttack[me.classid].doAttack(mon, !attacked);
        // couldn't get into position (behind a wall, across a gap) - leave it to the others for a bit
        // instead of retrying it over and over
        if (result === Attack.Result.FAILED || result === Attack.Result.CANTATTACK
          || (Attack.Result.FAILED_POSITION !== undefined && result === Attack.Result.FAILED_POSITION)) {
          fails += 1;
          if (fails >= 2) {
            _unreachable[t.gid] = Date.now() + Time.seconds(15);
            break;
          }
        } else {
          fails = 0;
        }
        attacked = true;
      } catch (e) {
        console.warn("Party :: focus fire error - " + (e.message || e));
        break;
      }
      delay(20);
    }

    attacked && Pickit.pickItems();
    return attacked;
  };

  /**
   * One short slice of following + fighting next to a party member. Callers loop on this.
   * @param {string} profile
   * @returns {boolean}
   */
  Party.assistTick = function (profile) {
    Party.blockQuestPickup = true;
    _helping = { profile: profile, tick: Date.now() };
    _inAssist += 1;

    try {
      const info = Party.readGameFile(profile);
      const name = Party.charNameOf(profile);
      if (!name) {
        delay(500);
        return false;
      }

      const partyUnit = Misc.findPlayer(name);
      if (!partyUnit) {
        delay(500);
        return false;
      }

      let area = partyUnit.area || (info && sameGame(info.game) ? info.area : 0);
      if (!area) {
        delay(500);
        return false;
      }

      const act = sdk.areas.actOf(area);

      const theirs = info && sameGame(info.game) ? info : null;
      const rally = theirs ? theirs.rally : null;

      // they are in town
      if (sdk.areas.Towns.includes(area)) {
        // we are the taxi and just opened their portal: wait right here for the party to come through
        const cab = Party.state.taxi;
        if (settings.TaxiHoldSeconds > 0 && cab && cab.ready && cab.area && !me.inTown && me.inArea(cab.area)
          && Date.now() - (cab.readyAt || 0) < Time.seconds(settings.TaxiHoldSeconds)) {
          _holdWatch = _holdWatch || { hp: me.hp };
          if (defend(_holdWatch, 20)) {
            if (_taxiHoldLogged !== cab.readyAt) {
              _taxiHoldLogged = cab.readyAt;
              ev("hold", "taxi holding at the portal in " + getAreaName(cab.area) + " for " + name);
            }
            me.overhead("Party: holding at the taxi portal for " + name);
            delay(250);
            return true;
          }
          _holdWatch = null;
        }
        // popped to town in the middle of their script - the meeting point is their portal in the field,
        // not town: wait there (they come back through it) instead of following them in and walking back
        let trip = theirs ? theirs.townTrip : null;
        // their file can lag behind (TownChicken blocks the heartbeat until it's done) - it still says where
        // they were in the field, which is where their portal is
        if (!trip && theirs && !theirs.inTown && theirs.area && !sdk.areas.Towns.includes(theirs.area)) {
          trip = { area: theirs.area, x: theirs.x, y: theirs.y, tick: theirs.tick || Date.now() };
        }
        let midScript = !!trip && !!theirs.running && Date.now() - trip.tick < Time.minutes(settings.PortalHoldMinutes);
        if (settings.HoldAtPortal && midScript && !me.inArea(trip.area) && me.accessToAct(sdk.areas.actOf(trip.area))) {
          me.overhead("Party: going to wait at " + name + "'s portal (" + getAreaName(trip.area) + ")");
          travelTo(trip.area, name, rally);
          return true;
        }
        if (settings.HoldAtPortal && midScript && !me.inTown && me.inArea(trip.area)) {
          if (getDistance(me.x, me.y, trip.x, trip.y) > 6) {
            try {
              Pather.moveNear(trip.x, trip.y, 4);
            } catch (e) {
              // ignore
            }
          }
          _holdWatch = _holdWatch || { hp: me.hp };
          if (!defend(_holdWatch, 20)) {
            // getting hurt waiting here - go wait in town instead
            _holdWatch = null;
            Town.goToTown();
            return true;
          }
          me.overhead("Party: holding at " + name + "'s portal");
          delay(250);
          return true;
        }
        _holdWatch = null;
        if (!me.inTown || me.act !== act) {
          let walked = false;
          if (!me.inTown && me.act === act) {
            // town is right next door (Blood Moor, Rocky Waste...) - walk, keep the town portal scrolls
            try {
              let here = getArea(me.area);
              let next = !!here && here.exits.some(function (exit) {
                return exit.target === area;
              });
              walked = next && Pather.moveToExit(area, true) && me.inTown;
            } catch (e) {
              walked = false;
            }
          }
          !walked && (me.accessToAct(act) ? Town.goToTown(act) : Town.goToTown());
        }
        townChores();
        delay(500);
        return true;
      }

      // they're the taxi and still on the way to open a portal: wait for it in town, don't chase them area by area
      let cab = theirs ? theirs.taxi : null;
      if (settings.Taxi && cab && !cab.ready && !cab.failed && cab.since && Date.now() - cab.since < Time.seconds(settings.TaxiWait)
        && cab.area && !me.inArea(cab.area) && me.accessToAct(sdk.areas.actOf(cab.area))) {
        const cabAct = sdk.areas.actOf(cab.area);
        if (!me.inTown || me.act !== cabAct) Town.goToTown(cabAct);
        townChores();
        me.overhead("Party: waiting for " + name + "'s portal to " + getAreaName(cab.area));
        delay(500);
        return true;
      }

      // different area - go to them
      if (!me.inArea(area)) {
        if (!me.accessToAct(act)) {
          me.overhead("Party: can't reach " + name + " in " + getAreaName(area));
          // don't make them wait for us
          _helping = { profile: "", tick: 0 };
          !me.inTown && Town.goToTown();
          delay(2000);
          return false;
        }

        me.inTown && townChores();
        me.overhead("Party: going to " + name + " (" + getAreaName(area) + ")");
        return travelTo(area, name, rally);
      }

      // same area - stay close and fight what they are fighting
      let unit = Misc.getPlayerUnit(name);
      let [tx, ty] = unit ? [unit.x, unit.y] : [partyUnit.x, partyUnit.y];

      // 0. leader is regrouping - if we have Battle Orders, buff the party once we're next to them
      let gather = info && sameGame(info.game) ? info.gather : null;
      if (settings.BattleOrders && gather && gather.id !== _lastBOGather && hasBO() && tx && ty
        && getDistance(me.x, me.y, tx, ty) <= 12) {
        _lastBOGather = gather.id;
        try {
          me.overhead("Party: Battle Orders!");
          Precast.doPrecast(true);
        } catch (e) {
          console.warn("Party :: battle orders failed - " + (e.message || e));
        }
      }

      // 0b. they're stuck trying to move and we're right next to them - probably in their way: step behind them
      let blocked = info && sameGame(info.game) ? info.blocked : null;
      if (settings.MakeWay && blocked && blocked.area === me.area && Date.now() - blocked.tick < 3000
        && blocked.tick !== _madeWayFor && getTickCount() >= _makeWayUntil && tx && ty && getDistance(me.x, me.y, tx, ty) <= 8) {
        _madeWayFor = blocked.tick;
        makeWay(tx, ty, blocked, name);
        return true;
      }
      // just stepped aside - don't walk straight back into the doorway
      const holdBack = getTickCount() < _makeWayUntil;

      // 1. hit their target first
      if (!holdBack && focusFire(profile, name)) {
        return true;
      }

      // they're hurt: stay tighter and clear a wider area around them
      const hurt = !!theirs && theirs.hp > 0 && theirs.hp < settings.HurtHelpHp;
      const followDist = hurt ? Math.min(settings.FollowDistance, settings.HurtHelpDistance) : settings.FollowDistance;

      // 2. no target - stay right on them
      if (!holdBack && tx && ty && getDistance(me.x, me.y, tx, ty) > followDist) {
        try {
          Pather.moveNear(tx, ty, Math.max(3, followDist - 3));
        } catch (e) {
          // ignore, try again next tick
        }
      }

      // 3. only clear what's close (anything attacking us / them) so we don't wander off
      Attack.clear(hurt ? Math.max(settings.AssistRange, settings.HurtHelpRange) : settings.AssistRange);

      if (needTownFromField()) {
        _lastFieldTownTrip = getTickCount();
        Town.visitTown(me.needRepair().length > 0);
      }

      delay(100);
      return true;
    } catch (e) {
      console.warn("Party :: assist error - " + (e.message || e));
      delay(1000);
      return false;
    } finally {
      Party.blockQuestPickup = false;
      _inAssist = Math.max(0, _inAssist - 1);
      _helping.profile && (_helping.tick = Date.now());
    }
  };

  /**
   * Is everyone in `needers` (that is still in game) finished with `step`
   * @param {number} step
   * @param {string[]} needers
   */
  const allDone = function (step, needers) {
    return needers.every(function (p) {
      if (p === myProfile) return Party.state.doneStep >= step;
      if (!Party.inGame(p)) return true;
      let info = Party.readGame(p);
      // can't read them but they're in game - give them the benefit of the doubt until timeout
      return !!info && info.doneStep >= step;
    });
  };

  /**
   * Pick who to help: an unfinished needer (leader first), otherwise the leader
   * @param {number} step
   * @param {string[]} needers
   * @returns {string}
   */
  const pickTarget = function (step, needers) {
    let pending = (needers || []).filter(function (p) {
      if (p === myProfile) return false;
      if (!Party.inGame(p)) return false;
      let info = Party.readGame(p);
      return !info || info.doneStep < step;
    });

    if (pending.includes(leader)) return leader;
    if (pending.length) return pending[0];
    // everyone's finished this step - wait for the next plan instead of chasing the host across acts
    return "";
  };

  /**
   * Help whoever is still working on `step` until they're all done
   * @param {number} step
   * @param {string[]} needers
   * @param {number} timeoutMinutes
   */
  const assistUntilDone = function (step, needers, timeoutMinutes) {
    const start = getTickCount();
    let announced = false;

    while (!allDone(step, needers)) {
      if (getTickCount() - start > Time.minutes(timeoutMinutes)) {
        log("Stopped waiting on step " + step + " after " + timeoutMinutes + " min", true);
        break;
      }
      if (!Party.keepAlive()) break;
      if (me.dead) break;

      let target = pickTarget(step, needers);
      if (!target || target === myProfile) {
        delay(500);
        continue;
      }

      if (!announced) {
        announced = true;
        console.log("ÿc8[Party]ÿc0 helping " + target + " with " + Party.state.script);
      }

      Party.assistTick(target);
    }
  };

  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
  // Rush - a brand new (far behind) member gets rushed through the acts by the party's teleporter
  // so it catches up with everyone else, the way kolbot's own AutoRush system does it:
  //  - the one being rushed MAKES THE GAME (quest objects - the orifice, Travincal - follow the game
  //    maker) and runs kolbot's scripts/Rushee.js: it picks up the cube / staff parts, cubes and places
  //    the staff, talks to the npcs and changes acts on the rusher's chat calls ("1", "2", "changeact N")
  //  - the rusher runs kolbot's AutoRush steps (libs/systems/autorush) for what it still needs
  //  - everyone else waits in town and follows the act changes
  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //

  /** the AutoRush steps we use, in order, and the act each one is in. Side quests are left to normal party play. */
  const RUSH_STEPS = [
    ["andariel", 1], ["cube", 2], ["amulet", 2], ["staff", 2], ["summoner", 2], ["duriel", 2],
    ["travincal", 3], ["mephisto", 3], ["diablo", 4],
  ];
  const rushStepAct = function (name) {
    for (let i = 0; i < RUSH_STEPS.length; i++) {
      if (RUSH_STEPS[i][0] === name) return RUSH_STEPS[i][1];
    }
    return 9;
  };

  let _rushNeeds = { tick: 0, value: [] };
  /** the AutoRush steps we still need, by kolbot's own quest checks (published for the rusher) */
  const rushNeeds = function () {
    if (Date.now() - _rushNeeds.tick < 5000) return _rushNeeds.value;
    try {
      const { sequenceCheck } = require("../../systems/autorush/RushConstants");
      _rushNeeds = {
        tick: Date.now(),
        value: RUSH_STEPS.filter(function (st) {
          return !!sequenceCheck[st[0]] && !sequenceCheck[st[0]].check();
        }).map(function (st) {
          return st[0];
        }),
      };
    } catch (e) {
      _rushNeeds.tick = Date.now();
    }
    return _rushNeeds.value;
  };

  /** rush attempts for a profile at its current act - stop trying after 3 failed games in the same act */
  const rushFailFile = function (profile) {
    return filePath(profile, "rush");
  };

  /** everything the rusher says in game (kolbot's AutoRush talks over chat) - numbered so the rushee can't miss one */
  const _said = [];
  let _saidSeq = 0;
  /** true once our say() wrapper is in place */
  let _sayTracked = false;
  /** during a rush the rusher and rushee talk over real game chat (SoloPlay normally keeps chat silent) */
  let _rushChat = false;

  /**
   * Should this game be a rush? The member furthest behind gets rushed when it is at least
   * RushWhenBehindActs acts behind everyone else and a teleporting member that is ahead is online.
   * Works the same in and out of game, so everyone agrees on who hosts.
   * @returns {{ rushee: string, rusher: string, targetAct: number } | null}
   */
  Party.rushPlan = function () {
    if (!enabled || !settings.Rush || settings.RushUseScripts) return null;
    const online = members.filter(function (m) {
      return m === myProfile || fresh(Party.readOog(m), Math.min(settings.StaleAfter, 120));
    });
    if (online.length < 2) return null;

    let rushee = online[0];
    for (let m of online) {
      Party.progressScore(m) < Party.progressScore(rushee) && (rushee = m);
    }
    const others = online.filter(function (m) {
      return m !== rushee;
    });
    const rScore = Party.progressScore(rushee);
    let tScore = Infinity;
    others.forEach(function (m) {
      tScore = Math.min(tScore, Party.progressScore(m));
    });
    const rRank = Math.floor(rScore / 10), rAct = Math.floor(rScore) % 10 || 1;
    const tRank = Math.floor(tScore / 10), tAct = Math.floor(tScore) % 10 || 1;
    // everyone else is in a later difficulty: rush all the way through this one
    const targetAct = tRank > rRank ? 5 : tAct;
    if (targetAct - rAct < Math.max(1, settings.RushWhenBehindActs)) return null;

    // the rusher: the one named in settings, else the highest level member that can teleport
    let rusher = "";
    const wanted = lc(settings.Rusher || "");
    if (wanted && others.includes(wanted)) {
      rusher = wanted;
    } else {
      let bestLevel = -1;
      others.forEach(function (m) {
        let info = Party.readGameFile(m);
        if (!info || !info.canTele) return;
        let level = info.level || (info.progress && info.progress.level) || 0;
        level > bestLevel && (bestLevel = level, rusher = m);
      });
    }
    if (!rusher) return null;
    // three rush games in a row that didn't get it out of this act: stop trying, play it normally
    let tries = readJSON(rushFailFile(rushee));
    if (tries && tries.count >= 3 && Date.now() - (tries.tick || 0) < Time.minutes(180)) {
      let info = Party.readGameFile(rushee);
      let act = info && info.progress ? info.progress.act : 0;
      if (!act || act === tries.act) return null;
    }
    return { rushee: rushee, rusher: rusher, targetAct: targetAct };
  };

  /**
   * We are being rushed and made this game: run kolbot's Rushee script until the rusher says "quit".
   * @param {{ rushee: string, rusher: string, targetAct: number }} rush
   * @param {number} step
   */
  /** when the rush we're being given counts as stuck (0 = no rush running) */
  let _rushDeadline = 0;
  let _rushQuitAt = 0;

  /** every EventSnapshotSeconds: where we are, life, what we're doing (and a line when we die) */
  const eventSnapshot = function () {
    if (!settings.EventLog || !me.ingame || !me.gameReady) return;
    if (me.dead !== _snapDead) {
      _snapDead = !!me.dead;
      _snapDead && ev("death", "died at " + me.x + "," + me.y + " hp " + me.hpPercent + "%");
    }
    if (!settings.EventSnapshotSeconds || Date.now() - _snapAt < Time.seconds(settings.EventSnapshotSeconds)) return;
    _snapAt = Date.now();
    const st = Party.state || {};
    const helping = _helping && _helping.profile && Date.now() - (_helping.tick || 0) < 15000 ? _helping.profile : "";
    ev("snap", "x=" + me.x + " y=" + me.y + " hp=" + me.hpPercent + " mp=" + me.mpPercent
      + " merc=" + (function () {
        try {
          const m = me.getMerc();
          return m ? Math.round(m.hp * 100 / (m.hpmax || 128)) : "none";
        } catch (e) {
          return "?";
        }
      })()
      + " town=" + (me.inTown ? 1 : 0) + " step=" + (st.step || 0) + " script=" + (st.script || "") + " running=" + (st.running || "")
      + " helping=" + helping + " game=" + (currentGameId() || ""));
  };

  /** background worker: end a rush game that's gone nowhere for too long */
  const rushWatchdog = function () {
    if (_rushQuitAt) {
      // asked kolbot to quit a while ago and we're still here - pull the plug
      if (Date.now() - _rushQuitAt > Time.seconds(15)) {
        _rushQuitAt = 0;
        try {
          me.ingame && quit();
        } catch (e) {
          // ignore
        }
      }
      return;
    }
    if (!_rushDeadline || Date.now() < _rushDeadline) return;
    _rushDeadline = 0;
    log("The rush is stuck (nothing finished in " + Math.round((Date.now() - (Party.state.rushStart || Date.now())) / 60000)
      + " min) - ending the rush game, normal play next game", true);
    Object.assign(Party.state, { phase: "end", script: "", running: "", finishedGame: currentGameId() });
    Party.writeGame();
    _rushQuitAt = Date.now();
    try {
      scriptBroadcast("quit");
    } catch (e) {
      // ignore
    }
  };

  /** where we last saw anything change (see stallWatchdog) */
  let _stall = { x: 0, y: 0, area: 0, sig: "", since: 0, fired: false };

  /**
   * Background worker: the safety net for stalls nobody thought of. If we haven't moved and nothing about the game
   * (our step, the leader's step and position) has changed for StallMinutes, leave the game and start fresh.
   */
  const stallWatchdog = function () {
    if (!settings.StallMinutes || _stall.fired || _rushDeadline || !me.ingame || !me.gameReady) return;
    let sig = Party.state.step + "|" + Party.state.phase + "|" + Party.state.script + "|" + Party.state.running;
    if (isFollower) {
      let ls = Party.readGame(leader);
      ls && (sig += "|" + ls.step + "|" + ls.phase);
    }
    // anyone else moving counts too (we may be standing still while they finish something)
    members.forEach(function (m) {
      if (m === myProfile) return;
      let g = Party.readGame(m);
      g && (sig += "|" + g.area + "|" + Math.round((g.x || 0) / 30) + "|" + Math.round((g.y || 0) / 30));
    });
    const moved = me.area !== _stall.area || getDistance(me.x, me.y, _stall.x, _stall.y) > 30;
    if (moved || sig !== _stall.sig || !_stall.since) {
      _stall = { x: me.x, y: me.y, area: me.area, sig: sig, since: Date.now(), fired: false };
      return;
    }
    if (Date.now() - _stall.since < Time.minutes(settings.StallMinutes)) return;
    _stall.fired = true;
    log("Nothing has moved for " + settings.StallMinutes + " minutes (" + getAreaName(me.area)
      + (Party.state.running ? ", " + Party.state.running : "") + ") - leaving this game to start fresh", true);
    Object.assign(Party.state, { phase: isLeader ? "end" : "left", script: "", running: "", finishedGame: currentGameId() });
    Party.writeGame();
    _rushQuitAt = Date.now(); // rushWatchdog pulls the plug if the quit doesn't take
    try {
      scriptBroadcast("quit");
    } catch (e) {
      // ignore
    }
  };

  const runAsRushee = function (rush, step) {
    const seqs = rushNeeds().filter(function (n) {
      return rushStepAct(n) < rush.targetAct;
    });
    if (!seqs.length) return step;
    const rusherName = Party.charNameOf(rush.rusher);
    if (!rusherName) return step;

    // count this attempt (reset when we've made it to a new act)
    let tries = readJSON(rushFailFile(myProfile)) || {};
    tries = tries.act === me.highestAct ? tries : { act: me.highestAct, count: 0 };
    tries.count += 1;
    tries.tick = Date.now();
    writeJSON(rushFailFile(myProfile), tries);

    step += 1;
    Object.assign(Party.state, {
      step: step, phase: "run", script: "rush", rusher: rush.rusher, rushee: myProfile, rushSeqs: seqs,
      needers: [myProfile], running: "being rushed by " + rusherName,
    });
    Party.writeGame();
    log("Being rushed by " + rusherName + " (try " + tries.count + "): " + seqs.join(", "), true);

    try {
      const { RushConfig } = require("../../systems/autorush/RushConfig");
      const { RushModes } = require("../../systems/autorush/RushConstants");
      RushConfig[me.profile] = { type: RushModes.quester, config: { Leader: rusherName } };
      Config.Leader = rusherName;
      if (!isIncluded("scripts/Rushee.js") && !include("scripts/Rushee.js")) throw new Error("couldn't load scripts/Rushee.js");
      _rushChat = true;
      // kolbot's Rushee: answers the rusher's calls until it says "quit", then leaves the game
      // kolbot's scripts are top-level `const X = new Runnable(...)` (the Loader finds them on global)
      const rushee = typeof Rushee !== "undefined" ? Rushee : global.Rushee;
      if (!rushee || typeof rushee.action !== "function") throw new Error("scripts/Rushee.js has no action");
      Party.state.rushStart = Date.now();
      _rushDeadline = settings.RushStepMinutes > 0 ? Date.now() + Time.minutes(settings.RushStepMinutes * (seqs.length + 1)) : 0;
      rushee.action();
    } catch (e) {
      log("Rush: kolbot's Rushee stopped - " + (e.message || e), true);
    }
    _rushChat = false;
    _rushDeadline = 0;
    Party.state.running = "";
    Party.writeGame();
    return step;
  };

  /**
   * We are the rusher (a follower in the rushee's game): run kolbot's AutoRush steps it still needs,
   * then end the rush game ("quit") so the next game is normal party play.
   * @param {object} ls - the rushee's (leader's) game file
   * @returns {number} the rush step
   */
  const runAsRusher = function (ls) {
    let lib = null;
    try {
      lib = require("../../systems/autorush/AutoRush");
    } catch (e) {
      log("Rush: couldn't load kolbot's AutoRush (" + (e.message || e) + ")", true);
      return ls.step;
    }
    const rusheeName = Party.charNameOf(leader);
    const seqs = RUSH_STEPS.map(function (st) {
      return st[0];
    }).filter(function (n) {
      return Array.isArray(ls.rushSeqs) && ls.rushSeqs.includes(n);
    });
    _rushChat = true;
    _rusherRun = true;
    Party.state.running = "rushing " + rusheeName;
    Party.writeGame();
    log("Rushing " + rusheeName + ": " + seqs.join(", "), true);
    // kolbot's Rushee takes its orders from whoever says this
    say("i am rusher");

    for (let n of seqs) {
      if (!Party.keepAlive() || me.dead || !Party.inGame(leader)) break;
      Party.state.running = "rushing " + rusheeName + ": " + n;
      Party.writeGame();
      log("Rush: " + n, true);
      let ok = false;
      try {
        Town.doChores();
        ok = lib[n](rusheeName) !== false;
      } catch (e) {
        log("Rush: " + n + " failed - " + (e.message || e), true);
      }
      if (!ok) {
        log("Rush stopped at " + n + " - " + rusheeName + " gets another go next game", true);
        break;
      }
    }
    // done: end the rush game, everyone starts a fresh one (normal party play from where the rushee is now)
    try {
      !me.inTown && Town.goToTown();
      delay(3000);
      log("Rush finished - ending the rush game", true);
      say("quit");
    } catch (e) {
      // ignore
    }
    _rusherRun = false;
    Party.state.running = "";
    Party.writeGame();
    return ls.step;
  };

  /**
   * Rush helper (we are neither the rusher nor the one being rushed): go out to the rusher and fight next to
   * it instead of waiting in town. Back to town when we get hurt.
   * @param {string} rusher
   * @returns {boolean} true = we are out helping (skip the town wait this round)
   */
  const rushHelpTick = function (rusher) {
    try {
      const info = Party.readGameFile(rusher);
      if (!info || !sameGame(info.game) || !Party.inGame(rusher) || info.dead || info.inTown
        || !info.area || sdk.areas.Towns.includes(info.area)) {
        _rushAssistFails = 0;
        return false;
      }
      if (!me.accessToAct(sdk.areas.actOf(info.area))) return false;
      if (_rushHurt) {
        if (me.hpPercent >= 75) _rushHurt = false;
        else return false;
      } else if (me.hpPercent < settings.RushHelpMinHp) {
        _rushHurt = true;
        log("Rush help: hurt (" + me.hpPercent + "%) - back to town to recover", true);
        !me.inTown && Town.goToTown();
        return false;
      }
      Party.state.running = "helping " + (Party.charNameOf(rusher) || rusher) + " rush";
      const ok = Party.assistTick(rusher);
      _rushAssistFails = ok ? 0 : _rushAssistFails + 1;
      // a few failed ticks in a row (can't see them, no portal yet) - give up for now and wait in town
      return _rushAssistFails < 8;
    } catch (e) {
      console.warn("Party :: rush help error - " + (e.message || e));
      return false;
    }
  };

  /**
   * Neither rushing nor being rushed: wait in town and follow the act changes (the rusher waits for
   * the whole party to be in the next act's town before it moves on).
   * @returns {number} the rush step
   */
  const rushWait = function () {
    let last = 0;
    let lost = 0;
    let noAccessLogged = 0;
    Party.state.running = "waiting in town (rush)";
    Party.writeGame();
    try {
      while (true) {
        if (!Party.keepAlive() || _leaderGone || me.dead) break;
        let ls = Party.readGameFile(leader);
        if (!ls || !sameGame(ls.game) || !Party.inGame(leader)) {
          !lost && (lost = getTickCount());
          if (getTickCount() - lost > Time.seconds(settings.LeaderLostTimeout)) break;
          delay(500);
          continue;
        }
        lost = 0;
        if (!(ls.phase === "run" && ls.script === "rush")) break;
        last = ls.step;
        // follow the one being rushed (it changes act first), or the rusher if it got there before us
        let rusherInfo = ls.rusher ? Party.readGame(ls.rusher) : null;
        const act = Math.max(ls.act || 0, (rusherInfo && rusherInfo.inTown && rusherInfo.act) || 0) || me.act;
        // the rusher is out in the field: join it and fight there
        if (settings.RushHelp && ls.rusher && ls.rusher !== myProfile && rushHelpTick(ls.rusher)) continue;
        Party.state.running = "waiting in town (rush)";
        try {
          !me.inTown && Town.goToTown();
          if (me.act !== act && me.accessToAct(act)) {
            Town.goToTown(act);
            Town.move("portalspot");
          } else if (me.act !== act && act !== noAccessLogged) {
            noAccessLogged = act;
            log("Rush: can't go to act " + act + " yet (not unlocked on this character) - waiting here", true);
          }
          townChores();
        } catch (e) {
          // ignore, try again next time round
        }
        me.overhead("Party: waiting in town while " + (Party.charNameOf(ls.rusher || "") || "the rusher") + " rushes " + (ls.charName || leader));
        delay(1000);
      }
    } finally {
      Party.state.running = "";
      Party.writeGame();
    }
    return last;
  };

  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
  // Leader loop
  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //


  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
  // Sharing runes
  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //

  const RUNE_NAMES = [
    "El", "Eld", "Tir", "Nef", "Eth", "Ith", "Tal", "Ral", "Ort", "Thul", "Amn", "Sol", "Shael", "Dol", "Hel", "Io",
    "Lum", "Ko", "Fal", "Lem", "Pul", "Um", "Mal", "Ist", "Gul", "Vex", "Ohm", "Lo", "Sur", "Ber", "Jah", "Cham", "Zod",
  ];
  /** @param {number} classid */
  const runeName = function (classid) {
    let n = RUNE_NAMES[classid - sdk.items.runes.El];
    return n ? n + " rune" : "rune " + classid;
  };

  // Party goal: the profile with "enigma": true in Settings/PartyGoals.json needs Enigma (Jah + Ith + Ber) to host.
  // Everybody else treats those three runes as spare until it has it, and the leader hands them over first.
  const ENIGMA_RUNES = [sdk.items.runes.Jah, sdk.items.runes.Ith, sdk.items.runes.Ber];
  let _goalsFile = null;

  /** profile that needs Enigma for the party (lower case) or "" */
  const enigmaHolder = function () {
    try {
      if (!_goalsFile) _goalsFile = readJSON("libs/SoloPlay/Settings/PartyGoals.json") || {};
      const t = _goalsFile.targets || {};
      for (let k in t) {
        if (t.hasOwnProperty(k) && t[k] && t[k].enigma) return lc(k);
      }
    } catch (e) {
      // ignore
    }
    return "";
  };

  /** does the Enigma holder still lack Enigma */
  const enigmaStillNeeded = function () {
    try {
      const holder = enigmaHolder();
      if (!holder) return false;
      if (holder === myProfile) return !me.checkItem({ name: sdk.locale.items.Enigma }).have;
      const g = Party.readGame(holder);
      return !(g && g.gear && g.gear.enigma === true);
    } catch (e) {
      return false;
    }
  };

  /** runes we still need for a runeword we have the base for (SoloPlay's own list) */
  const myRuneWants = function () {
    let out = [];
    try {
      if (Config.MakeRunewords) {
        Runewords.buildLists();
        Array.isArray(Runewords.needList) && (out = Runewords.needList.slice(0, 12));
      }
    } catch (e) {
      out = [];
    }
    try {
      if (enigmaHolder() === myProfile && enigmaStillNeeded()) {
        ENIGMA_RUNES.forEach(function (r) {
          !me.getItem(r) && out.indexOf(r) === -1 && out.unshift(r);
        });
      }
    } catch (e) {
      // ignore
    }
    return out;
  };

  /**
   * Runes we carry and have no use for: not part of any runeword we're set up to make, not set aside for a
   * runeword or a cube recipe.
   * @returns {ItemUnit[]}
   */
  const mySpareRuneItems = function () {
    try {
      const own = {};
      (Config.Runewords || []).forEach(function (rw) {
        rw && rw[0] && Array.isArray(rw[0].runes) && rw[0].runes.forEach(function (r) {
          own[r] = true;
        });
      });
      const wanted = myRuneWants();
      const cubeNeeds = (typeof Cubing !== "undefined" && Array.isArray(Cubing.neededIngredients))
        ? Cubing.neededIngredients.map(function (i) {
          return i.classid;
        })
        : [];
      const holder = enigmaHolder();
      const enigmaNeeded = !!holder && enigmaStillNeeded();
      return (me.findItems(-1, sdk.items.mode.inStorage) || []).filter(function (item) {
        if (item.itemType !== sdk.items.type.Rune) return false;
        if (enigmaNeeded && ENIGMA_RUNES.indexOf(item.classid) > -1) return holder !== myProfile;
        if (own[item.classid] || wanted.indexOf(item.classid) > -1 || cubeNeeds.indexOf(item.classid) > -1) return false;
        if (Runewords.validGids.indexOf(item.gid) > -1) return false;
        if (typeof Cubing !== "undefined" && Cubing.keepItem(item)) return false;
        return true;
      });
    } catch (e) {
      return [];
    }
  };

  /** put what we need and what we can spare in our game file */
  const publishRunes = function () {
    if (!settings.ShareRunes) return;
    Party.state.runeWants = myRuneWants();
    Party.state.runeSpares = mySpareRuneItems().map(function (i) {
      return i.classid;
    }).slice(0, 20);
  };

  /**
   * Leader: who gives which rune to whom. A rune goes to the member closest to finishing (fewest runes missing).
   * @returns {{ from: string, to: string, classid: number }[]}
   */
  const planRuneTrades = function () {
    const info = {};
    const here = [myProfile].concat(Party.activeFollowers());
    here.forEach(function (m) {
      let g = m === myProfile ? Party.state : Party.readGame(m);
      if (!g) return;
      info[m] = {
        wants: Array.isArray(g.runeWants) ? g.runeWants.slice(0) : [],
        spares: Array.isArray(g.runeSpares) ? g.runeSpares.slice(0) : [],
      };
    });
    const trades = [];
    here.forEach(function (giver) {
      if (!info[giver]) return;
      info[giver].spares.forEach(function (classid) {
        if (trades.length >= 6) return;
        let to = "";
        const eh = enigmaHolder();
        if (eh && eh !== giver && info[eh] && ENIGMA_RUNES.indexOf(classid) > -1 && info[eh].wants.indexOf(classid) > -1) {
          to = eh; // the Enigma rune goes to the one who needs it for the party first
        }
        !to && here.forEach(function (m) {
          if (m === giver || !info[m] || info[m].wants.indexOf(classid) === -1) return;
          if (!to || info[m].wants.length < info[to].wants.length) to = m;
        });
        if (!to) return;
        info[to].wants.splice(info[to].wants.indexOf(classid), 1);
        trades.push({ from: giver, to: to, classid: classid });
      });
    });
    return trades;
  };

  /** @param {number} classid */
  const groundRune = function (classid) {
    let item = Game.getItem(classid, sdk.items.mode.onGround);
    if (item) {
      do {
        if (item.distance < 15) return copyUnit(item);
      } while (item.getNext());
    }
    return null;
  };

  /** @param {number} classid */
  const countRune = function (classid) {
    return (me.findItems(classid, sdk.items.mode.inStorage) || []).length;
  };

  /**
   * Everyone: do our part of the leader's rune hand-offs. Each hand-off: both stand by the act 1 stash, the giver
   * drops the rune only once the taker is there, and takes it back if it isn't picked up.
   * @param {{ from: string, to: string, classid: number }[]} trades
   * @param {number} id
   */
  const tradeRound = function (trades, id) {
    const done = function () {
      Party.state.tradeDone = id;
      Party.state.tradeAt = "";
      Party.writeGame();
    };
    let mine = [];
    trades.forEach(function (t, n) {
      (t.from === myProfile || t.to === myProfile) && mine.push({ t: t, key: id + ":" + n });
    });
    if (!mine.length) {
      done();
      return;
    }

    try {
      (!me.inTown || me.act !== 1) && Town.goToTown(1);
      Town.move("stash");
    } catch (e) {
      done();
      return;
    }
    /** @param {string} who @param {string} field @param {string} key @param {boolean} [near] */
    const theyAre = function (who, field, key, near) {
      let g = Party.readGame(who);
      if (!g || g[field] !== key) return false;
      return !near || (g.area === me.area && getDistance(me, g.x, g.y) < 15);
    };

    mine.forEach(function (m) {
      const t = m.t;
      const giving = t.from === myProfile;
      const other = giving ? t.to : t.from;
      const otherName = Party.charNameOf(other) || other;
      const name = runeName(t.classid);
      try {
        Party.state.tradeAt = m.key;
        Party.writeGame();
        if (giving) {
          me.overhead("Party: giving " + name + " to " + otherName);
          if (!Misc.poll(function () {
            return theyAre(other, "tradeAt", m.key, true);
          }, 30000, 250)) {
            log(otherName + " didn't come for the " + name + " - keeping it", true);
            return;
          }
          let item = mySpareRuneItems().filter(function (i) {
            return i.classid === t.classid;
          })[0];
          if (!item) return;
          let dropped = item.drop();
          me.cancelUIFlags();
          if (!dropped) {
            log("Couldn't drop the " + name + " for " + otherName, true);
            return;
          }
          Party.state.tradeDrop = m.key;
          Party.writeGame();
          let taken = Misc.poll(function () {
            return theyAre(other, "tradeGot", m.key);
          }, 12000, 250);
          if (taken) {
            log("Gave " + otherName + " a " + name + " for its runeword", true);
          } else {
            let back = groundRune(t.classid);
            back && Pickit.pickItem(back, Pickit.Result.WANTED, "party share");
            log(otherName + " didn't pick up the " + name + (back ? " - took it back" : ""), true);
          }
        } else {
          me.overhead("Party: getting " + name + " from " + otherName);
          if (!Misc.poll(function () {
            return theyAre(other, "tradeDrop", m.key);
          }, 45000, 250)) return;
          const before = countRune(t.classid);
          let unit = Misc.poll(function () {
            return groundRune(t.classid);
          }, 3000, 200);
          unit && Pickit.pickItem(unit, Pickit.Result.WANTED, "party share");
          if (countRune(t.classid) > before) {
            Party.state.tradeGot = m.key;
            Party.writeGame();
            log("Got a " + name + " from " + otherName, true);
          }
        }
      } catch (e) {
        console.warn("Party :: rune hand-off failed - " + (e.message || e));
      }
    });
    try {
      me.cancelUIFlags();
      publishRunes();
    } catch (e) {
      // ignore
    }
    done();
  };

  /** Leader, at the start of a game: plan the hand-offs, do ours, wait for the others to finish theirs */
  const shareRunes = function () {
    if (!settings.ShareRunes || !me.inTown) return;
    try {
      publishRunes();
      Party.writeGame();
      const trades = planRuneTrades();
      if (!trades.length) return;
      const id = Date.now();
      log("Sharing runes: " + trades.map(function (t) {
        return (Party.charNameOf(t.from) || t.from) + " gives " + (Party.charNameOf(t.to) || t.to) + " a " + runeName(t.classid);
      }).join(", "), true);
      Object.assign(Party.state, { phase: "trade", trades: trades, tradeId: id });
      Party.writeGame();
      tradeRound(trades, id);
      const involved = [];
      trades.forEach(function (t) {
        [t.from, t.to].forEach(function (m) {
          m !== myProfile && involved.indexOf(m) === -1 && involved.push(m);
        });
      });
      Misc.poll(function () {
        return involved.every(function (m) {
          let g = Party.readGame(m);
          return !g || g.tradeDone === id || !Party.inGame(m);
        });
      }, 90000, 500);
    } catch (e) {
      console.warn("Party :: rune sharing failed - " + (e.message || e));
    } finally {
      Object.assign(Party.state, { phase: "", trades: [] });
      Party.writeGame();
    }
  };

  const runLeader = function () {
    // who is online and should show up
    const expected = followers.filter(function (f) {
      let info = Party.readOog(f);
      return fresh(info, Math.min(settings.StaleAfter, 120)) && info.role !== "catchup";
    });
    followers.forEach(function (f) {
      let info = Party.readOog(f);
      if (info && info.role === "catchup") {
        log(f + " is playing solo to catch up on: " + (info.catchUp || []).join(", "), true);
      }
    });

    Party.state.phase = "wait";
    Party.writeGame();

    if (expected.length) {
      const start = getTickCount();
      Town.goToTown();
      while (getTickCount() - start < Time.seconds(settings.WaitForMembers)) {
        let missing = expected.filter(function (f) {
          let info = Party.readGame(f);
          return !info || !info.ready || !Party.inMyParty(f);
        });
        if (!missing.length) break;
        me.overhead(
          "Party: waiting for " + missing.join(", ") + " ("
          + Math.round((Time.seconds(settings.WaitForMembers) - (getTickCount() - start)) / 1000) + "s)"
        );
        Party.keepAlive();
        delay(1000);
      }
      let here = Party.activeFollowers();
      let partied = here.filter(Party.inMyParty);
      log(
        "Starting with " + (here.length ? here.join(", ") : "nobody") + " (expected: " + expected.join(", ") + ")"
        + " | in party: " + (partied.length ? partied.join(", ") : "nobody"),
        true
      );
    } else {
      log("No followers online, playing like solo but still in party mode", true);
    }

    // hand each other the runes somebody needs (not after a mid-game restart - that was done at the start)
    !_resumeStep && Party.activeFollowers().length && shareRunes();

    // nobody came because the party is in another member's game (both of us decided to host): go join them
    // rather than play alone - one party, one game
    if (expected.length && !Party.activeFollowers().length) {
      let live = liveHost();
      if (live && live.with.length && !sameGame(live.game)) {
        log(
          "The party is in " + live.profile + "'s game (with " + live.with.join(", ") + ") - leaving to join it",
          true
        );
        me.overhead("Party: everyone is in " + live.profile + "'s game - joining it");
        Party.state.finishedGame = currentGameId();
        Party.state.phase = "left";
        Party.writeGame();
        _hostCache = { tick: 0, value: "" };
        scriptBroadcast("quit");
        delay(5000);
        return;
      }
    }

    // restarted mid-game as host: keep numbering after the last step so the followers (who already did those) answer
    let step = _resumeStep || 0;
    // restarted mid-game: what we already ran here, and what we went down in (see initInGame). Saved in the game
    // file so the next restart knows too.
    // plain arrays, not Sets: D2BS's engine can't Array.from() a Set (it came out empty, so nothing was remembered)
    const ranHere = _resumeRan.slice(0);
    const diedIn = Object.assign({}, _resumeDied);
    const toldSkip = [];
    Party.state.ranHere = ranHere.slice(0);
    Party.state.diedIn = diedIn;

    // runs we keep going down in as host: stay out of them for a few games (kept in our stuck file)
    let stuckData = Party.readStuck();
    if (!_resumeStep && settings.DangerCooldownGames > 0) {
      // a new game: one game off every cooldown
      Object.keys(stuckData.avoid).forEach(function (k) {
        stuckData.avoid[k] -= 1;
        stuckData.avoid[k] <= 0 && delete stuckData.avoid[k];
      });
      writeStuck(stuckData);
    }
    /** @param {string} s - not ours to run for now (others who need it still can, with us behind them) */
    const avoiding = function (s) {
      return settings.DangerCooldownGames > 0 && (stuckData.avoid[s] || 0) > 0;
    };
    let userSkip = readControl().skip;
    let endAsked = false;

    // game report (kept in the game file so a mid-game restart doesn't lose it)
    const report = (_resumeReport && typeof _resumeReport === "object")
      ? _resumeReport
      : { start: Date.now(), runs: [], restarts: 0, skipped: [] };
    _resumeStep && (report.restarts += 1);
    Party.state.report = report;
    const writeReport = function (why) {
      if (!settings.GameReport) return;
      try {
        const mins = Math.max(1, Math.round((Date.now() - report.start) / 60000));
        const here = [myProfile].concat(Party.activeFollowers());
        log("Game report: " + mins + " min, " + report.runs.length + " runs (" + (report.runs.join(", ") || "none") + ")"
          + (report.skipped.length ? ", left out: " + report.skipped.join(", ") : "")
          + ", host restarts: " + report.restarts + ", members: " + here.length + " - " + why, true);
        const row = [
          new Date().toISOString(), currentGameId(), ["Normal", "Nightmare", "Hell"][me.diff] || "", myProfile, mins,
          here.length, report.runs.length, report.restarts, report.runs.join(" "), report.skipped.join(" "), why,
        ].join(",") + "\n";
        const file = "logs/party-report.csv";
        !FileTools.exists(file)
          && FileTools.writeText(file, "time,game,difficulty,host,minutes,members,runs,host_restarts,run_list,left_out,ended\n");
        FileTools.appendText(file, row);
      } catch (e) {
        // the report is a nicety - never let it break the end of a game
      }
    };

    /** commands from command.txt, read between runs */
    const handleCommands = function () {
      const words = takeCommand();
      if (!words.length) return;
      const cmd = words[0];
      const arg = words[1] || "";
      const known = SoloIndex.scripts.indexOf(arg) > -1;
      if (cmd === "end") {
        endAsked = true;
        log("Command: end - ending this game after the current run", true);
      } else if (cmd === "skip" && known) {
        let c = readControl();
        c.skip.indexOf(arg) === -1 && c.skip.push(arg);
        writeJSON(controlPath(), c);
        userSkip = c.skip;
        log("Command: skip " + arg + " - the party leaves it out until you send: unskip " + arg, true);
      } else if (cmd === "unskip" && arg) {
        let c = readControl();
        c.skip = c.skip.filter(function (x) {
          return x !== arg;
        });
        writeJSON(controlPath(), c);
        userSkip = c.skip;
        delete stuckData.avoid[arg];
        writeStuck(stuckData);
        log("Command: unskip " + arg + " - back on the list", true);
      } else if (cmd === "status") {
        log("Status: step " + step + (Party.state.script ? " (" + Party.state.script + ")" : "")
          + " | skipping: " + (userSkip.join(", ") || "nothing")
          + " | host staying out of: " + (Object.keys(stuckData.avoid).join(", ") || "nothing")
          + " | with: " + (Party.activeFollowers().join(", ") || "nobody"), true);
      } else {
        log("Command not understood: " + words.join(" ") + " (use: end, skip <run>, unskip <run>, status)", true);
      }
    };

    /** @param {string} s @param {number} pass */
    const skipHere = function (s, pass) {
      if (userSkip.indexOf(s) > -1) {
        if (toldSkip.indexOf(s) === -1) {
          toldSkip.push(s);
          report.skipped.indexOf(s) === -1 && report.skipped.push(s);
          log("Leaving out " + s + " (skip command)", true);
        }
        return true;
      }
      if ((diedIn[s] || 0) >= 2) {
        if (toldSkip.indexOf(s) === -1) {
          toldSkip.push(s);
          report.skipped.indexOf(s) === -1 && report.skipped.push(s);
          log("Skipping " + s + " for the rest of this game - went down in it " + diedIn[s] + " times", true);
          if (settings.DangerCooldownGames > 0) {
            stuckData.avoid[s] = settings.DangerCooldownGames;
            writeStuck(stuckData);
            log("Staying out of " + s + " as host for the next " + settings.DangerCooldownGames
              + " games (someone else who needs it can still run it)", true);
          }
        }
        return true;
      }
      return pass === 1 && ranHere.indexOf(s) > -1;
    };
    let stop = false;

    // we're far behind and the party has a teleporter: get rushed through the acts first (we made the game, like kolbot's AutoRush wants)
    try {
      let rush = Party.rushPlan();
      if (rush && rush.rushee === myProfile && Party.inGame(rush.rusher)) {
        step = runAsRushee(rush, step);
      }
    } catch (e) {
      console.warn("Party :: rush failed - " + (e.message || e));
    }

    for (let pass = 1; pass <= 2 && !stop; pass++) {
      let list;

      if (pass === 1) {
        list = SoloIndex.scripts.slice(0);
      } else {
        // retry pass: union of everyone's retry lists, in script order
        let union = SoloIndex.retryList.slice(0);
        for (let f of Party.activeFollowers()) {
          let info = Party.readGame(f);
          info && Array.isArray(info.retry) && info.retry.forEach(function (s) {
            !union.includes(s) && union.push(s);
          });
        }
        list = SoloIndex.scripts.filter(function (s) {
          return union.includes(s);
        });
        if (!list.length) break;
        log("Retry pass: " + list.join(", "));
      }

      let pointer = 0;

      while (pointer < list.length) {
        if (!Party.keepAlive()) {
          log("Max party game time reached", true);
          stop = true;
          break;
        }

        step += 1;

        // 1. plan
        Object.assign(Party.state, {
          step: step, phase: "plan", pass: pass, from: pointer, list: list, script: "", needers: [],
        });
        Party.writeGame();

        const myNeeds = computeNeeds(list, pointer, pass);
        const active = Party.activeFollowers();
        /** @type {Record<string, string[]>} */
        const replies = {};
        const planStart = getTickCount();

        while (true) {
          let waiting = 0;
          for (let f of active) {
            if (replies[f]) continue;
            let info = Party.readGame(f);
            if (info && info.needsStep === step) {
              replies[f] = Array.isArray(info.needs) ? info.needs : [];
            } else if (Party.inGame(f)) {
              waiting += 1;
            }
          }
          if (!waiting || getTickCount() - planStart > Time.seconds(settings.PlanTimeout)) break;
          delay(200);
        }

        // 2. pick the first script anybody needs
        let index = -1;
        let needers = [];

        for (let i = pointer; i < list.length; i++) {
          if (skipHere(list[i], pass)) continue;
          let who = [];
          // a run we keep going down in: don't lead it ourselves for now
          if (myNeeds.includes(list[i])) {
            if (!avoiding(list[i])) {
              who.push(myProfile);
            } else if (toldSkip.indexOf("avoid:" + list[i]) === -1) {
              toldSkip.push("avoid:" + list[i]);
              log("Not leading " + list[i] + " this game (went down in it twice recently, "
                + stuckData.avoid[list[i]] + " more games)", true);
            }
          }
          for (let f in replies) {
            replies[f].includes(list[i]) && who.push(f);
          }
          if (who.length) {
            index = i;
            needers = who;
            break;
          }
        }

        if (index === -1) break;

        const script = list[index];
        pointer = index + 1;

        // quest-state of every member for this script, for comparing desync reports
        if (settings.NeedsLog) {
          try {
            const flagOf = function (q) {
              return q && q.hasOwnProperty(script) ? (q[script] === 1 ? "done" : q[script] === 0 ? "open" : "n/a") : "n/a";
            };
            let parts = [myProfile + "=" + flagOf(Party.questSnapshot()) + (myNeeds.includes(script) ? "(needs)" : "")];
            for (let f in replies) {
              let gi = Party.readGame(f);
              parts.push(f + "=" + flagOf(gi && gi.quests) + (replies[f].includes(script) ? "(needs)" : ""));
            }
            ev("needs", "step " + step + " " + script + " | " + parts.join(" "));
          } catch (e) {
            // ignore
          }
        }

        // 3. run
        Object.assign(Party.state, { phase: "run", script: script, needers: needers });
        Party.writeGame();
        log("Step " + step + ": " + script + " | running: " + needers.join(", "));

        if (needers.includes(myProfile)) {
          let result = runMine(script);
          if (result === "endrun") {
            stop = true;
          }
        }

        Party.state.doneStep = step;
        ranHere.indexOf(script) === -1 && ranHere.push(script);
        Party.state.ranHere = ranHere.slice(0);
        report.runs.push(script);
        Party.writeGame();
        handleCommands();
        endAsked && (stop = true);

        // 4. wait for (and help) everyone else that is running it
        assistUntilDone(step, needers, settings.SyncTimeout);

        if (me.dead) {
          stop = true;
          break;
        }
        if (stop) break;
      }
    }

    Object.assign(Party.state, { phase: "end", script: "", needers: [], finishedGame: currentGameId() });
    Party.writeGame();
    writeReport(endAsked ? "ended by command" : "finished the list");
    log("Leader finished the script list, ending game", true);
    // give followers a moment to see the end flag
    delay(2000);
  };

  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
  // Follower loop
  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //

  const runFollower = function () {
    let handledPlan = 0;
    let handledRun = 0;
    let lostSince = 0;
    let orphanSince = 0;
    let handledTrade = 0;

    const leaderState = function () {
      let info = Party.readGameFile(leader);
      if (!info || !fresh(info, 90) || !sameGame(info.game)) return null;
      return info;
    };

    /** answer a plan request (or pre-answer the next one) */
    const answer = function (step, list, from, pass) {
      Party.state.needs = computeNeeds(list, from, pass);
      Party.state.needsStep = step;
      Party.state.retry = SoloIndex.retryList.slice(0);
      Party.writeGame();
    };

    /**
     * Stay with the leader (fighting its targets) until it finishes `step`
     * @param {number} step
     * @param {string} script
     */
    const followLeaderThrough = function (step, script) {
      Party.state.running = script + " (with leader)";
      Party.writeGame();
      let lost = 0;

      while (true) {
        if (!Party.keepAlive() || me.dead) break;
        let ls = leaderState();
        if (!ls || !Party.inGame(leader)) {
          !lost && (lost = getTickCount());
          if (getTickCount() - lost > Time.seconds(settings.LeaderLostTimeout)) break;
          delay(500);
          continue;
        }
        lost = 0;
        if (ls.step !== step || ls.doneStep >= step || ls.phase !== "run") break;
        Party.assistTick(leader);
      }

      Party.state.running = "";
      Party.writeGame();
    };

    log(me.name + " joined as follower of " + leader);

    // make sure we are actually partied with the leader before doing anything (SimpleParty does the clicking)
    const partyStart = getTickCount();
    while (!Party.inMyParty(leader) && getTickCount() - partyStart < Time.seconds(45)) {
      me.overhead("Party: joining " + leader + "'s party");
      Party.keepAlive();
      delay(1000);
    }
    log(Party.inMyParty(leader) ? "Partied with leader " + leader : "Couldn't party with " + leader + " - continuing anyway", true);

    while (true) {
      if (!Party.keepAlive()) {
        log("Max party game time reached, leaving");
        break;
      }
      if (me.dead || _leaderGone) break;

      const ls = leaderState();
      const leaderHere = Party.inGame(leader);

      if (!ls || !leaderHere) {
        if (!lostSince) {
          lostSince = getTickCount();
          leaderLostLimit() > settings.LeaderLostTimeout
            && log(leader + " dropped out of the game - waiting in town for it to come back", true);
        }
        if (getTickCount() - lostSince > Time.seconds(leaderLostLimit())) {
          log("Leader isn't in this game anymore, leaving", true);
          break;
        }
        me.overhead("Party: waiting for leader " + leader);
        !me.inTown && Town.goToTown();
        delay(1000);
        continue;
      }
      if (lostSince && getTickCount() - lostSince > Time.seconds(settings.LeaderLostTimeout)) {
        log(leader + " is back", true);
      }
      lostSince = 0;

      if (ls.phase === "end") {
        log("Leader ended the game");
        break;
      }

      // the leader planned rune hand-offs: do our part
      if (ls.phase === "trade" && ls.tradeId && ls.tradeId !== handledTrade && Array.isArray(ls.trades)) {
        handledTrade = ls.tradeId;
        tradeRound(ls.trades, ls.tradeId);
        continue;
      }

      // the one we follow isn't leading this game (it's following someone too): nobody is. Leave instead of
      // waiting on each other forever; the next game gets a proper host.
      if (ls.role === "follower") {
        !orphanSince && (orphanSince = getTickCount());
        if (getTickCount() - orphanSince > Time.seconds(45)) {
          log("Nobody is leading this game (" + leader + " is following too) - leaving", true);
          Object.assign(Party.state, { phase: "left", finishedGame: currentGameId() });
          Party.writeGame();
          break;
        }
      } else {
        orphanSince = 0;
      }

      const list = Array.isArray(ls.list) && ls.list.length ? ls.list : SoloIndex.scripts;

      if (ls.phase === "plan" && ls.step > handledPlan) {
        handledPlan = ls.step;
        // always re-answer with fresh info (a pre-answer may already be there, this just updates it)
        answer(ls.step, list, ls.from, ls.pass);
        continue;
      }

      // the leader (game maker) is being rushed: the rusher runs kolbot's AutoRush steps, everyone else waits in town
      if (ls.phase === "run" && ls.step > handledRun && ls.script === "rush") {
        const lastStep = ls.rusher === myProfile ? runAsRusher(ls) : rushWait();
        handledRun = Math.max(handledRun, lastStep || ls.step);
        handledPlan = Math.max(handledPlan, handledRun);
        Party.state.doneStep = handledRun;
        Party.writeGame();
        continue;
      }

      if (ls.phase === "run" && ls.step > handledRun) {
        handledRun = ls.step;
        handledPlan = Math.max(handledPlan, ls.step);
        _scriptStep = ls.step;
        const needers = Array.isArray(ls.needers) ? ls.needers : [];

        // we can teleport - run ahead and open a portal for everyone. Running this one ourselves (not with the
        // leader)? stay there and start it from the portal instead of coming back to town for it
        if (Party.taxiProfile() === myProfile && Party.taxiDestination(ls.script)) {
          const selfRun = needers.includes(myProfile) && !(settings.LeaderLedScripts && needers.includes(leader));
          taxiRun(ls.step, ls.script, selfRun);
        }

        if (needers.includes(myProfile)) {
          if (settings.LeaderLedScripts && needers.includes(leader)) {
            // leader is doing it too - stick to the leader and fight together instead of running our own copy
            followLeaderThrough(ls.step, ls.script);
            // the leader dropped out in the middle of it (chicken, crash): the boss isn't necessarily dead and this
            // wasn't a real try - wait for it to come back (it plans this again) instead of counting a miss
            if (!Party.inGame(leader)) {
              log(leader + " dropped out during " + ls.script + " - not counting it as a try");
              continue;
            }
            // the leader did the work - if all that's left is talking to an npc, just do that
            let stillNeed = questStillNotDone(ls.script);
            if (stillNeed && collectReward(ls.script)) {
              stillNeed = questStillNotDone(ls.script);
            }
            // still need it but the boss already died in this game (we were in town, too far...)? running it
            // again only walks the whole area for nothing - try again next game
            if (stillNeed && bossQuests.includes(ls.script)) {
              if (ls.script === "smith") {
                // only one hammer drops per game, so only one of us can finish this each game - not a failed try
                // (two of those used to send a member off to solo games)
                log(me.name + " still needs the smith's hammer - one per game, its turn comes in a later game");
              } else {
                log(me.name + " missed the " + ls.script + " kill - it's dead in this game, trying again next game");
                noteAttempt(ls.script);
              }
              stillNeed = false;
            }
            // still need it after that (no quest credit, etc)? run it ourselves, leader will come help
            if (stillNeed && Party.inGame(leader)) {
              log(me.name + " still needs " + ls.script + " after following, running it now");
              me.overhead("Party: catching up on " + ls.script);
              runMine(ls.script);
              noteAttempt(ls.script);
            } else {
              doneThisPass.add(ls.script);
            }
          } else {
            me.overhead("Party: running " + ls.script);
            runMine(ls.script);
            noteAttempt(ls.script);
          }
        }

        Party.state.doneStep = ls.step;
        // pre-answer the next plan so a busy follower doesn't miss it
        answer(ls.step + 1, list, list.indexOf(ls.script) + 1, ls.pass);
        continue;
      }

      // nothing new from the leader - go help someone
      let target = ls.phase === "run" ? pickTarget(ls.step, ls.needers) : leader;
      if (target && target !== myProfile) {
        Party.assistTick(target);
      } else {
        delay(250);
      }
    }

    // remember this game is done so the entry script doesn't rejoin it
    Party.state.finishedGame = currentGameId();
    Party.state.phase = "left";
    Party.writeGame();
  };

  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
  // In game entry points
  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //

  let _initialized = false;
  /** leader is running one of its own scripts right now */
  let _leaderBusy = false;
  let _leaderSeenTick = 0;
  let _leaderGone = false;
  let _lastWatch = 0;
  let _lastPaceCheck = 0;
  let _paceCooldownUntil = 0;
  /**
   * our town portal - D2 only lets you have ONE, making a new one closes the old one
   * @type {{ area: number, tick: number } | null}
   */
  let _myPortal = null;
  /** >0 while the main thread is making/taking a portal or going to town - background waits must not run then */
  let _busyDepth = 0;
  /** keep this many town portals for our own town trips - party portals don't use the last ones */
  const TP_RESERVE = 4;
  /** we are running kolbot's AutoRush for the leader right now (rush helpers join us in the field) */
  let _rusherRun = false;
  let _taxiHoldLogged = 0;
  let _snapAt = 0;
  let _snapDead = false;
  let _rushPortalAt = 0;
  let _rushHurt = false;
  let _rushAssistFails = 0;

  const tpCharges = function () {
    try {
      let count = 0;
      me.getItemsEx(-1, sdk.items.mode.inStorage).forEach(function (i) {
        if (!i.isInInventory) return;
        if (i.classid === sdk.items.TomeofTownPortal) count += i.getStat(sdk.stats.Quantity);
        if (i.classid === sdk.items.ScrollofTownPortal) count += 1;
      });
      return count;
    } catch (e) {
      return 99;
    }
  };

  /** our portal from this trip out of town is still standing in this area */
  const myPortalHere = function () {
    return !!_myPortal && _myPortal.area === me.area && _myPortal.tick > _leftTownAt;
  };

  /** monsters close to us that we'd be ignoring if we stood still */
  const monstersNear = function (range) {
    try {
      let mon = Game.getMonster();
      if (mon) {
        do {
          if (mon.attackable && getDistance(me, mon) <= range) return true;
        } while (mon.getNext());
      }
    } catch (e) {
      return true;
    }
    return false;
  };

  /**
   * Standing still (waiting for the party / holding at a portal): fight back instead of soaking hits.
   * Ranged monsters (quill rats, shamans, archers) shoot from well past melee range, so any loss of life
   * means "clear around us", not just monsters right next to us.
   * @param {{hp: number}} watch - keeps the last life we saw (start it with { hp: me.hp })
   * @param {number} range - normal fight range
   * @returns {boolean} false when life is getting low and we should stop waiting (normal play / chicken take over)
   */
  const defend = function (watch, range) {
    let hit = me.hp < watch.hp;
    try {
      if (hit || monstersNear(range)) Attack.clear(hit ? Math.max(range, 30) : range);
    } catch (e) {
      // ignore
    }
    watch.hp = me.hp;
    return !(me.hpPercent < 60 || (hit && me.hpPercent < 75));
  };

  /**
   * The leader isn't in the game: is it likely to come back (it was leading this game, didn't end it, and its bot
   * is still running and not in some other game)? Then wait HostRejoinWait instead of LeaderLostTimeout.
   * @returns {number} seconds to wait
   */
  const leaderLostLimit = function () {
    if (!settings.HostRejoinWait) return settings.LeaderLostTimeout;
    try {
      let g = Party.readGameFile(leader);
      if (!g || g.role !== "leader" || !sameGame(g.game)) return settings.LeaderLostTimeout;
      if (["end", "left", "gone"].includes(g.phase) || (g.finishedGame && sameGame(g.finishedGame))) {
        return settings.LeaderLostTimeout;
      }
      let o = Party.readOog(leader);
      if (!o || !fresh(o, 30)) return settings.LeaderLostTimeout;
      if (o.status === "ingame" && o.game && !sameGame(o.game)) return settings.LeaderLostTimeout;
      return Math.max(settings.LeaderLostTimeout, settings.HostRejoinWait);
    } catch (e) {
      return settings.LeaderLostTimeout;
    }
  };

  /**
   * Follower: if the leader leaves the game (chicken, death, crash, game over) we leave too and wait for the next one.
   * Runs from the background worker, so it works even in the middle of a script.
   */
  const leaderWatchdog = function () {
    if (_leaderGone || Date.now() - _lastWatch < 2000) return;
    _lastWatch = Date.now();
    if (!me.gameReady) return;

    if (Party.inGame(leader)) {
      _leaderSeenTick = Date.now();
      return;
    }
    // only start counting once we've seen them in this game
    if (!_leaderSeenTick) return;

    if (Date.now() - _leaderSeenTick > Time.seconds(leaderLostLimit())) {
      _leaderGone = true;
      Party.state.finishedGame = currentGameId();
      Party.state.phase = "left";
      Party.writeGame();
      log("Leader left the game - leaving and waiting for the next one", true);
      me.overhead("Party: leader left, leaving game");
      scriptBroadcast("quit");
    }
  };

  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
  // Runner - whoever is running their own script while party members help them
  // (usually the leader). The runner keeps ONE meeting point (its portal) and only waits
  // for its helpers at planned moments - never in the middle of something else.
  // ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ //

  /** true while a regroup / pace wait is running (no nesting) */
  let _waiting = false;
  /** area -> tick we last regrouped there this script */
  let _regroupedAt = {};
  let _lastArrive = { area: 0, tick: 0 };

  let _bossAreas = null;
  /** quest/boss areas - the runner waits longer there so nobody misses the fight */
  const bossAreas = function () {
    if (!_bossAreas) {
      const a = sdk.areas;
      _bossAreas = [
        a.DenofEvil, a.BurialGrounds, a.TowerCellarLvl5, a.CatacombsLvl4, a.Tristram, a.DurielsLair,
        a.ArcaneSanctuary, a.CanyonofMagic, a.Travincal, a.DuranceofHateLvl3, a.ChaosSanctuary,
        a.ArreatSummit, a.WorldstoneLvl3, a.ThroneofDestruction,
      ].filter(Boolean);
    }
    return _bossAreas;
  };

  /**
   * Quest bosses only count for party members that are in the area when they die. Who still needs this quest
   * and isn't here (town trip, not through the portal yet)?
   * @returns {string[]}
   */
  /** the monster(s) whose death is the quest, by script - nothing else (seal bosses, minions) gets held */
  const QUEST_BOSS = {
    andariel: [156], duriel: [211], mephisto: [242], diablo: [243], baal: [544], bloodraven: [267],
    radament: [229], izual: [256], summoner: [250], smith: [402], ancients: [540, 541, 542],
  };
  let _holdScript = "";
  const needersAway = function () {
    let script = "";
    let needers = [];
    if (_leaderBusy && _scriptName) {
      script = _scriptName;
      needers = (Party.state && Array.isArray(Party.state.needers)) ? Party.state.needers : [];
    } else if (isFollower) {
      const ls = Party.readGameFile(leader);
      if (!ls || !sameGame(ls.game) || ls.phase !== "run") return [];
      script = ls.script;
      needers = Array.isArray(ls.needers) ? ls.needers : [];
    }
    _holdScript = script;
    if (!script || !bossQuests.includes(script)) return [];
    return needers.filter(function (p) {
      if (p === myProfile || !Party.inGame(p)) return false;
      const info = Party.readGame(p);
      return !!info && !info.dead && !!info.ready && info.area !== me.area;
    });
  };

  let _bossHold = { gid: -1, since: 0 };
  let _bossHoldLogged = -1;
  /** called before every attack: hold the killing blow of a quest boss until the quest's needers are here */
  const holdBossKill = function (unit) {
    if (!settings.BossHoldSeconds || !unit || me.inTown || me.dead) return;
    if (unit.hpPercent > settings.BossHoldHp) return;
    needersAway(); // sets _holdScript
    const ids = QUEST_BOSS[_holdScript];
    if (!ids || !ids.includes(unit.classid)) return;
    if (_bossHold.gid !== unit.gid) _bossHold = { gid: unit.gid, since: Date.now() };
    let hp = me.hp;
    while (Date.now() - _bossHold.since < Time.seconds(settings.BossHoldSeconds) && !me.dead && me.hp >= hp * 0.9
      && me.hpPercent >= 60 && unit.hp > 0 && Party.keepAlive()) {
      const away = needersAway();
      if (!away.length) return;
      if (_bossHoldLogged !== unit.gid) {
        _bossHoldLogged = unit.gid;
        ev("hold", "boss kill held at " + unit.hpPercent + "% for " + away.join(", "));
      }
      me.overhead("Party: holding the kill for " + away.join(", "));
      delay(500);
    }
  };

  /** is it safe to stand still and wait right now (not in the middle of a portal, town trip or TownChicken) */
  const safeToWait = function () {
    if (_waiting || _busyDepth > 0 || me.inTown || me.dead) return false;
    try {
      if (typeof SoloEvents !== "undefined" && SoloEvents.townChicken && SoloEvents.townChicken.running) return false;
    } catch (e) {
      // ignore
    }
    return true;
  };

  /**
   * Party members helping US right now (they publish who they're helping). The leader also counts
   * followers that are following it through a shared script.
   * @returns {string[]}
   */
  const myHelpers = function () {
    return members.filter(function (m) {
      if (m === myProfile || !Party.inGame(m)) return false;
      let info = Party.readGame(m);
      if (!info || info.dead || !info.ready) return false;
      return info.helping === myProfile && Date.now() - (info.helpTick || 0) < 15000;
    });
  };

  /** helpers that aren't next to us */
  const notWithUs = function (helpers, range) {
    return helpers.filter(function (f) {
      let info = Party.readGame(f);
      if (!info || info.dead || !Party.inGame(f)) return false;
      return info.area !== me.area || getDistance(me.x, me.y, info.x, info.y) > range;
    });
  };

  /** we left town through one of our hooks (waypoint / portal / exit) */
  const noteLeftTown = function () {
    _inTownSeen = false;
    _leftTownAt = Date.now() - 300;
  };

  /**
   * Put a town portal down here for helpers that aren't here.
   * @param {boolean} [viaExit] - we walked in through an exit (not a waypoint / portal)
   */
  const leaderPortal = function (viaExit) {
    if (!settings.LeaderPortals || !_leaderBusy || me.inTown || me.dead) return;
    // already put one down here since we last left town (going back through our own portal closes it)
    if (myPortalHere()) return;
    // don't spend the scrolls we need to get back to town ourselves
    if (tpCharges() <= TP_RESERVE) return;

    let needs = myHelpers().filter(function (f) {
      let info = Party.readGame(f);
      return !!info && info.area !== me.area;
    });
    // walking area to area (Durance 3 -> 2 -> 3, Catacombs 2 -> 3 -> 4): only one portal can exist and a new one
    // closes the one helpers are heading for. Helpers out in the field are already on their way - only someone
    // still in town needs a portal, and then only once our last one is a while old.
    if (viaExit && _myPortal && _myPortal.tick > _leftTownAt) {
      if (Date.now() - _myPortal.tick < Time.seconds(45)) return;
      needs = needs.filter(function (f) {
        let info = Party.readGame(f);
        return !!info && info.inTown;
      });
    }
    if (!needs.length) return;

    try {
      if (Pather.makePortal(false)) {
        log("Portal down in " + getAreaName(me.area) + " for " + needs.join(", "));
      }
    } catch (e) {
      console.warn("Party :: couldn't make portal - " + (e.message || e));
    }
  };

  /**
   * Wait (up to `seconds`) for every helper to be next to us, fighting anything that comes close.
   * Whoever has Battle Orders casts it once everyone is together.
   * @param {number} seconds
   */
  const regroup = function (seconds) {
    if (!seconds || !safeToWait() || me.hpPercent < 60) return false;
    let helpers = myHelpers();
    if (!helpers.length) return false;

    const boInParty = settings.BattleOrders && (hasBO() || helpers.some(function (f) {
      let info = Party.readGame(f);
      return !!info && info.hasBO;
    }));
    const notReady = function () {
      let away = notWithUs(helpers, 12);
      if (away.length || !boInParty) return away;
      return helpers.filter(function (f) {
        let info = Party.readGame(f);
        return !!info && !info.dead && !info.bo;
      }).concat(haveBOState() ? [] : [myProfile]);
    };

    if (!notReady().length) return false;

    _waiting = true;
    _gatherCount += 1;
    _gather = { id: _gatherCount, area: me.area, until: Date.now() + Time.seconds(seconds) };
    Party.writeGame();
    let castBO = false;
    const watch = { hp: me.hp };
    try {
      while (Date.now() < _gather.until) {
        if (me.dead || me.inTown) break;
        if (!defend(watch, 25)) {
          log("Low on life while waiting for the party - carrying on");
          break;
        }
        let waiting = notReady();
        if (!waiting.length) break;
        // everyone's here - if we have BO, cast it now (helpers with BO do the same on their side)
        if (!castBO && hasBO() && !notWithUs(helpers, 12).length) {
          castBO = true;
          try {
            Precast.doPrecast(true);
          } catch (e) {
            // ignore
          }
        }
        me.overhead("Party: waiting for " + waiting.filter(function (w) {
          return w !== myProfile;
        }).join(", ") + (boInParty ? " (Battle Orders)" : ""));
        delay(250);
        Party.writeGame();
      }
    } finally {
      _gather = null;
      _waiting = false;
    }
    return true;
  };

  /**
   * We just arrived somewhere new while running our own script. The only places the runner waits.
   * @param {"wp"|"portal"|"return"|"exit"} kind
   */
  const arrive = function (kind) {
    if (!_leaderBusy || !safeToWait()) return;
    // the same arrival can come through two hooks (waypoint hook -> portal hook)
    if (_lastArrive.area === me.area && Date.now() - _lastArrive.tick < 5000) return;
    _lastArrive = { area: me.area, tick: Date.now() };

    let helpers = myHelpers();
    if (!helpers.length) return;

    // 1. meeting point: one portal right here for anyone who isn't
    leaderPortal(kind === "exit");

    // 2. planned wait
    const boss = bossAreas().includes(me.area);
    if (kind === "exit" && !boss) return; // walking through - pace checks keep them close
    if (kind !== "return" && _regroupedAt[me.area] && Date.now() - _regroupedAt[me.area] < Time.seconds(60)) return;
    _regroupedAt[me.area] = Date.now();
    let seconds = boss ? Math.max(settings.GatherWait, settings.BossWait) : settings.GatherWait;
    if (boss) {
      // anyone who still needs this boss for their quest and isn't here yet? give them longer
      const needers = (Party.state && Array.isArray(Party.state.needers)) ? Party.state.needers : [];
      const missing = notWithUs(helpers.filter(function (h) {
        return needers.includes(h);
      }), settings.WaitDistance);
      if (missing.length) seconds = Math.max(seconds, settings.BossWaitNeeders || 0);
    }
    regroup(seconds);
  };

  /**
   * Short hold when a helper falls behind. Runs right after we finish a move (never in the middle of one).
   */
  const paceCheck = function () {
    if (!settings.LeaderWaits || !_leaderBusy || !safeToWait()) return;
    if (Date.now() - _lastPaceCheck < 1500 || Date.now() < _paceCooldownUntil) return;
    _lastPaceCheck = Date.now();
    if (!me.idle) return;

    const helpers = myHelpers();
    if (!helpers.length) return;
    const lagging = function () {
      return notWithUs(helpers, settings.WaitDistance);
    };

    let behind = lagging();
    if (!behind.length || monstersNear(20)) return;

    _waiting = true;
    try {
      const start = Date.now();
      const startHp = me.hp;
      me.overhead("Party: waiting for " + behind.join(", "));
      while (Date.now() - start < Time.seconds(settings.MaxWaitSeconds)) {
        delay(250);
        Party.writeGame();
        if (me.dead || me.inTown || monstersNear(25) || me.hp < startHp) break;
        behind = lagging();
        if (!behind.length) break;
      }
    } finally {
      _waiting = false;
    }
    // let the runner move for a bit before checking again
    _paceCooldownUntil = Date.now() + Time.seconds(4);
  };

  /** Call once from SoloPlay.js after Config/Pickit init. */
  Party.initInGame = function () {
    if (!Party.enabled || _initialized) return false;
    _initialized = true;
    // our scripts restarted inside a game we already ended or left (the exit didn't go through)? don't start
    // playing in it - nobody is hosting it anymore, and whoever is still here would end up waiting on us
    let mine = null;
    try {
      mine = Party.readGameFile(myProfile);
      _staleGame = !!(mine && mine.finishedGame && sameGame(mine.finishedGame));
    } catch (e) {
      _staleGame = false;
    }
    // SoloPlay's Pather.move calls this when a move keeps failing (see PatherOverrides)
    global.__partyNoteBlocked = Party.noteBlocked;

    // who made this game is the host for this game
    let gameHost = "";
    for (let m of members) {
      let info = Party.readOog(m);
      if (info && info.hosting && info.status === "ingame" && sameGame(info.game)) {
        gameHost = m;
        break;
      }
    }
    // no host flag: whoever is (or just was - our own scripts restarting mid-game) leading this game still is.
    // Without this a host that restarts follows someone who follows it, and nobody leads.
    if (!gameHost) {
      const done = ["end", "left", "gone"];
      for (let m of members) {
        let g = m === myProfile ? mine : Party.readGameFile(m);
        if (g && g.role === "leader" && sameGame(g.game) && !done.includes(g.phase) && fresh(g, m === myProfile ? 120 : 20)) {
          gameHost = m;
          break;
        }
      }
    }
    if (gameHost === myProfile && mine && mine.role === "leader" && sameGame(mine.game) && mine.step > 0) {
      _resumeStep = mine.step;
      _resumeRan = Array.isArray(mine.ranHere) ? mine.ranHere.slice(0) : [];
      _resumeReport = mine.report || null;
      _resumeDied = mine.diedIn && typeof mine.diedIn === "object" ? Object.assign({}, mine.diedIn) : {};
      if (mine.phase === "run" && mine.script) {
        _resumeDied[mine.script] = (_resumeDied[mine.script] || 0) + 1;
      }
      log("Our scripts restarted - still this game's host, carrying on after step " + _resumeStep
        + (mine.phase === "run" && mine.script ? " (went down during " + mine.script + ")" : ""), true);
    }
    // nothing at all (shouldn't happen) - same answer for everyone: configured leader if it's here
    if (!gameHost) {
      gameHost = (configuredLeader === myProfile || Party.inGame(configuredLeader)) ? configuredLeader : Party.hostProfile();
    }
    setHost(gameHost);
    Party.state.role = role;
    let hostWhy = "";
    if (leader !== configuredLeader) {
      let rush = null;
      try {
        rush = Party.rushPlan();
      } catch (e) {
        rush = null;
      }
      hostWhy = rush && rush.rushee === leader ? " (furthest behind - " + rush.rusher + " rushes it)" : " (furthest behind)";
    }
    log("This game's host: " + leader + hostWhy, true);

    // invite / accept everyone (games are passworded so it's just us)
    Config.PublicMode = true;

    // record what we say in game - when we rush someone, kolbot's AutoRush gives its calls over chat
    try {
      const sayBeforeParty = global.say;
      if (typeof sayBeforeParty === "function") {
        const sayWrapper = function (msg) {
          try {
            _said.push({ n: ++_saidSeq, msg: String(msg), tick: Date.now() });
            _said.length > 30 && _said.splice(0, _said.length - 30);
            Party.writeGame();
          } catch (e) {
            // ignore
          }
          // SoloPlay keeps chat silent (prints instead); kolbot's rush talks over chat, so say it for real then
          const real = _rushChat && typeof global._say === "function" ? global._say : sayBeforeParty;
          return real.apply(this, arguments);
        };
        global.say = sayWrapper;
        _sayTracked = global.say === sayWrapper;
      }
    } catch (e) {
      // ignore
    }

    // remember what we last said overhead - the Party Dashboard shows it
    try {
      const overheadBeforeParty = me.overhead;
      if (typeof overheadBeforeParty === "function") {
        me.overhead = function (msg) {
          try {
            _lastSay = { msg: String(msg || "").replace(/ÿc./g, ""), tick: Date.now() };
          } catch (e) {
            // ignore
          }
          return overheadBeforeParty.apply(me, arguments);
        };
      }
    } catch (e) {
      // ignore
    }

    // portal / town-trip guards
    const busy = function (obj, key, after) {
      const original = obj[key];
      obj[key] = function () {
        _busyDepth += 1;
        let result;
        try {
          result = original.apply(this, arguments);
        } finally {
          _busyDepth = Math.max(0, _busyDepth - 1);
        }
        try {
          after && after(result);
        } catch (e) {
          // ignore
        }
        return result;
      };
    };
    let _portalFrom = 0;
    const originalMakePortal = Pather.makePortal;
    Pather.makePortal = function () {
      _portalFrom = me.area;
      return originalMakePortal.apply(this, arguments);
    };
    busy(Pather, "makePortal", function (result) {
      // made one (use=true lands us in town, so remember where it was made)
      result && _portalFrom && !sdk.areas.Towns.includes(_portalFrom) && (_myPortal = { area: _portalFrom, tick: Date.now() });
    });
    busy(Pather, "usePortal");
    busy(Pather, "useWaypoint");
    const choresBeforeParty = Town.doChores;
    Town.doChores = function () {
      // we're the taxi and already standing where our script is going (see taxiRun) - its opening town visit
      // would undo the trip. Skip it once. Potions and repairs don't count: a teleporting sorc always used some
      // potions and item charges on the way (charges count as "repair"), TownChicken still goes when it's urgent,
      // and the next town visit fixes the rest. Only a dead merc is worth the trip now.
      const t = _taxiLanded;
      if (t && t.self && !t.choresSkipped && !me.inTown) {
        if (t.step === _scriptStep && me.inArea(t.area)) {
          t.choresSkipped = true;
          let mercDown = false;
          try {
            mercDown = me.needMerc();
          } catch (e) {
            mercDown = false;
          }
          if (!mercDown) {
            log("Staying at " + getAreaName(t.area) + " by the taxi portal - town visit skipped", true);
            return true;
          }
          log("Merc is down - going to town before " + (_scriptName || "the script"), true);
        } else {
          log("Taxi landing doesn't match (step " + t.step + "/" + _scriptStep + ", area " + t.area + "/" + me.area + ") - doing the town visit", true);
        }
      }
      try {
        // in town now - this publishes the town trip (where our portal is) right away
        Party.writeGame();
      } catch (e) {
        // ignore
      }
      return choresBeforeParty.apply(this, arguments);
    };
    busy(Town, "doChores");

    // no town portals left: kolbot gives up and quits the game when there are other players around.
    // In party mode try a party member's portal, the waypoint, or walk back instead.
    const originalGoToTown = Town.goToTown;
    let townFallbackBusy = false;
    Town.goToTown = function () {
      // the walk back can itself ask for town (low life, no portals...): don't start another fallback inside one
      if (!townFallbackBusy && !me.inTown && !me.dead && !me.getTpTool()) {
        townFallbackBusy = true;
        try {
          me.overhead("Party: out of town portals, finding another way to town");
          console.log("ÿc8[Party]ÿc0 out of town portals in " + getAreaName(me.area) + " - using another way to town");
          let town = sdk.areas.townOf(me.area);
          let portal = Pather.getPortal(town);
          if (portal) {
            Pather.usePortal(null, null, portal);
          }
          if (!me.inTown && Pather.wpAreas.includes(me.area) && me.haveWaypoint(me.area)) {
            Pather.getWP(me.area) && Pather.useWaypoint(town);
          }
          !me.inTown && Pather.journeyTo(town);
        } catch (e) {
          console.warn("Party :: town fallback failed - " + (e.message || e));
        } finally {
          townFallbackBusy = false;
        }
      }
      return originalGoToTown.apply(this, arguments);
    };
    busy(Town, "goToTown");

    // never pick up quest items while helping someone else - they're theirs
    const originalCheckItem = Pickit.checkItem;
    Pickit.checkItem = function (unit) {
      if (Party.blockQuestPickup && unit && sdk.quest.items.includes(unit.classid)) {
        return { result: Pickit.Result.UNWANTED, line: null };
      }
      return originalCheckItem.apply(this, arguments);
    };

    // record what we attack so the party can focus the same monster
    try {
      const classAttack = ClassAttack[me.classid];
      if (classAttack && typeof classAttack.doAttack === "function" && !classAttack.__partyHooked) {
        const originalDoAttack = classAttack.doAttack;
        classAttack.doAttack = function (unit) {
          try {
            holdBossKill(unit);
          } catch (e) {
            // never block an attack over this
          }
          Party.noteTarget(unit);
          return originalDoAttack.apply(this, arguments);
        };
        classAttack.__partyHooked = true;
      }
    } catch (e) {
      console.warn("Party :: couldn't hook doAttack - " + (e.message || e));
    }

    // keep our state file fresh while the main thread is busy (runs inside delay())
    const Worker = require("../../modules/Worker");
    Worker.runInBackground.partyHeartbeat = function () {
      try {
        if (Date.now() - _lastGameWrite > 1000) {
          Party.writeGame();
        }
        isFollower && leaderWatchdog();
        rushWatchdog();
        stallWatchdog();
        eventSnapshot();
        // no waiting from in here any more - the heartbeat runs inside delay(), which can be the middle of making
        // or taking a portal. The runner only waits at planned moments (see arrive / paceCheck hooks).
      } catch (e) {
        // never let the heartbeat kill the main thread
      }
      return true;
    };

    // rusher: put a town portal down at a quiet spot so the helpers can come and fight with us
    Worker.runInBackground.rushHelpPortal = function () {
      try {
        if (!settings.RushHelp || !_rusherRun || Date.now() - _rushPortalAt < Time.seconds(25)) return true;
        if (!safeToWait() || me.hpPercent < 50 || monstersNear(25) || tpCharges() <= TP_RESERVE) return true;
        if (myPortalHere() && Date.now() - _myPortal.tick < Time.seconds(120)) return true;
        const away = members.filter(function (m) {
          if (m === myProfile || m === leader || !Party.inGame(m)) return false;
          const info = Party.readGame(m);
          if (!info || info.dead || !info.ready) return false;
          return info.area !== me.area;
        });
        if (!away.length) return true;
        _rushPortalAt = Date.now();
        if (Pather.makePortal(false)) {
          log("Rush: portal down in " + getAreaName(me.area) + " for " + away.join(", "));
        }
      } catch (e) {
        // never let this kill the main thread
      }
      return true;
    };

    // runner: heading back to the area we just popped to town from - use our own portal (helpers are waiting at it)
    if (settings.HoldAtPortal) {
      const waypointBeforeReturn = Pather.useWaypoint;
      Pather.useWaypoint = function (targetArea) {
        try {
          if (_leaderBusy && me.inTown && _townTrip && targetArea === _townTrip.area
            && Date.now() - _townTrip.tick < Time.minutes(settings.PortalHoldMinutes)) {
            let back = _townTrip.area;
            Town.move("portalspot");
            let portal = Misc.poll(function () {
              return Pather.getPortal(back, me.name);
            }, 3000, 250);
            if (portal && Pather.usePortal(back, me.name)) {
              log("Back through our portal to " + getAreaName(back));
              return true;
            }
          }
        } catch (e) {
          console.warn("Party :: portal back failed - " + (e.message || e));
        }
        return waypointBeforeReturn.apply(this, arguments);
      };
    }

    // everyone: when the taxi is opening a portal to where this script is going, take it instead of the waypoint
    if (settings.Taxi) {
      // ...and once we're there through its portal, the script's own walk there is already done
      const journeyBeforeTaxi = Pather.journeyTo;
      Pather.journeyTo = function (area) {
        _taxiPath && notePath();
        if (pastByTaxi(area)) return true;
        let result = journeyBeforeTaxi.apply(this, arguments);
        _taxiPath && notePath();
        return result;
      };
      const exitBeforeTaxi = Pather.moveToExit;
      Pather.moveToExit = function (targetArea) {
        _taxiPath && notePath();
        if (pastByTaxi(targetArea)) return true;
        // part of a chain is behind us - carry on from where we are
        if (Array.isArray(targetArea) && _taxiLanded && _taxiLanded.step === _scriptStep && me.inArea(_taxiLanded.area)) {
          let at = targetArea.indexOf(me.area);
          if (at > -1 && at === targetArea.length - 1) return true;
          if (at > -1) {
            let args = Array.prototype.slice.call(arguments);
            args[0] = targetArea.slice(at + 1);
            return exitBeforeTaxi.apply(this, args);
          }
        }
        let result = exitBeforeTaxi.apply(this, arguments);
        _taxiPath && notePath();
        return result;
      };
      const clearBeforeTaxi = Pather.clearToExit;
      Pather.clearToExit = function (currentArea, targetArea) {
        if (pastByTaxi(targetArea)) return true;
        return clearBeforeTaxi.apply(this, arguments);
      };
      const waypointBeforeTaxi = Pather.useWaypoint;
      Pather.useWaypoint = function (targetArea) {
        try {
          if (_scriptName && rideTaxi(targetArea)) return true;
          // already past that waypoint through the taxi portal
          if (pastByTaxi(targetArea)) return true;
        } catch (e) {
          console.warn("Party :: taxi hook - " + (e.message || e));
        }
        return waypointBeforeTaxi.apply(this, arguments);
      };
    }

    // runner: arriving somewhere new is when we put the meeting point (portal) down and wait for our helpers
    const waypointBeforeArrive = Pather.useWaypoint;
    Pather.useWaypoint = function () {
      let wasInTown = me.inTown;
      let trip = _townTrip;
      let result = waypointBeforeArrive.apply(this, arguments);
      try {
        if (!me.inTown && me.area) {
          wasInTown && noteLeftTown();
          arrive(wasInTown && trip && trip.area === me.area ? "return" : "wp");
        }
      } catch (e) {
        console.warn("Party :: arrive (waypoint) - " + (e.message || e));
      }
      return result;
    };
    const portalBeforeArrive = Pather.usePortal;
    Pather.usePortal = function () {
      let wasInTown = me.inTown;
      let trip = _townTrip;
      let result = portalBeforeArrive.apply(this, arguments);
      try {
        if (wasInTown && !me.inTown) {
          noteLeftTown();
          arrive(trip && trip.area === me.area ? "return" : "portal");
        }
      } catch (e) {
        console.warn("Party :: arrive (portal) - " + (e.message || e));
      }
      return result;
    };
    const exitBeforeArrive = Pather.moveToExit;
    Pather.moveToExit = function (targetArea, use) {
      let before = me.area;
      let wasInTown = me.inTown;
      let result = exitBeforeArrive.apply(this, arguments);
      try {
        if (use && me.area !== before && !me.inTown) {
          wasInTown && noteLeftTown();
          arrive("exit");
        }
      } catch (e) {
        console.warn("Party :: arrive (exit) - " + (e.message || e));
      }
      return result;
    };
    // runner: short catch-up pauses happen right after a move finishes, never in the middle of something
    const moveBeforePace = Pather.move;
    Pather.move = function () {
      let result = moveBeforePace.apply(this, arguments);
      _taxiPath && notePath();
      try {
        // moves keep happening during TownChicken / chores when the background heartbeat is blocked
        Date.now() - _lastGameWrite > 1000 && Party.writeGame();
        _leaderBusy && paceCheck();
      } catch (e) {
        // ignore
      }
      return result;
    };

    Party.state.ready = false;
    Party.state.finishedGame = "";
    Party.writeGame();

    return true;
  };

  /** Replaces Loader.run() in party mode */
  Party.run = function () {
    if (!Party.enabled) return Loader.run();

    // same difficulty bookkeeping Loader.run does
    let updatedDifficulty = Check.nextDifficulty();
    if (updatedDifficulty) {
      CharData.updateData("me", "setDifficulty", updatedDifficulty);
      !me.realm && Messaging.sendToScript("D2BotSoloPlay.dbj", "diffChange");
    }

    if (_staleGame) {
      log("Still in " + (currentGameId() || "the old game") + ", a game we already ended - leaving", true);
      Object.assign(Party.state, { phase: "left", finishedGame: currentGameId() });
      Party.writeGame();
      scriptBroadcast("quit");
      delay(5000);
      try {
        me.ingame && quit();
      } catch (e) {
        // ignore
      }
      return true;
    }

    try {
      publishRunes();
    } catch (e) {
      // ignore
    }
    Party.state.ready = true;
    Party.writeGame();

    try {
      isLeader ? runLeader() : runFollower();
    } catch (e) {
      console.error(e);
      log("Party loop crashed: " + (e.message || e), true);
    }

    if (!updatedDifficulty) {
      updatedDifficulty = Check.nextDifficulty(false);
      if (updatedDifficulty) {
        CharData.updateData("me", "setDifficulty", updatedDifficulty);
        !me.realm && Messaging.sendToScript("D2BotSoloPlay.dbj", "diffChange");
      }
    }

    // quests we were stuck on that got done in this game (e.g. we hosted)
    try {
      let stuck = Party.readStuck();
      let changed = false;
      Object.keys(stuck.scripts).forEach(function (script) {
        if (!questNotDone(script)) {
          delete stuck.scripts[script];
          changed = true;
        }
      });
      changed && writeStuck(stuck);
    } catch (e) {
      // ignore
    }

    Party.state.ready = false;
    Party.writeGame();

    return true;
  };

  module.exports = Party;
})(module);
