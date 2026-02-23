const path = require("path");
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PUBLIC_DIR = path.join(__dirname, "public");
app.use(express.static(PUBLIC_DIR));

// ✅ 防呆：保证首页永远返回 index.html
app.get("/", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "index.html")));

const PORT = process.env.PORT || 3000;

// ---------- Game Config ----------
const MIN_PLAYERS = 4;
const MAX_PLAYERS = 8;
const TOTAL_ROUNDS = 8;

const REGIME_FEUDAL = "分封制";
const REGIME_COUNTY = "郡县制";

const PHASE_LOBBY = "lobby";
const PHASE_CENTRAL = "central";
const PHASE_LOCAL = "local";
const PHASE_ENDED = "ended";

// ---------- Helpers ----------
function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
function avg(nums) { return nums.length ? nums.reduce((s, x) => s + x, 0) / nums.length : 0; }
function round1(n) { return Math.round(n * 10) / 10; }

// ---------- Room State ----------
const rooms = new Map();

function makeRoom(code) {
  return {
    code,
    phase: PHASE_LOBBY,
    round: 0,
    regime: REGIME_FEUDAL,

    players: new Map(), // socketId -> {id,name}
    emperorId: null,

    central: { army: 10, treasury: 10, stability: 8 },
    locals: new Map(),  // socketId -> {army,morale,ambition}

    rebellionSuccessCount: 0,

    // choices for current round
    centralChoice: null,
    localChoices: new Map(), // socketId -> choiceKey

    // logs
    eventHistory: [], // { round, title, lines:[] }

    // special modals
    lastSwitchNotice: null, // {round:5,title,sections:[{h,lines:[]}]}
    lastEndSummary: null,   // {title,reason,sections:[{h,lines:[]}]}

    // stats for switch/end summary
    roundStats: [] // array of snapshots per round
  };
}

function ensureRoom(code) {
  if (!rooms.has(code)) rooms.set(code, makeRoom(code));
  return rooms.get(code);
}

function initLocals(room) {
  room.locals.clear();
  for (const [id] of room.players.entries()) {
    if (id === room.emperorId) continue;
    room.locals.set(id, { army: 5, morale: 6, ambition: randInt(1, 5) });
  }
}

function publicState(room) {
  const players = [];
  for (const [id, p] of room.players.entries()) {
    players.push({ id, name: p.name, role: id === room.emperorId ? "中央（皇帝）" : "地方" });
  }

  const locals = [];
  for (const [id, st] of room.locals.entries()) {
    const p = room.players.get(id);
    locals.push({
      id,
      name: p?.name ?? "Unknown",
      army: st.army,
      morale: st.morale,
      ambition: st.ambition
    });
  }

  return {
    code: room.code,
    phase: room.phase,
    round: room.round,
    totalRounds: TOTAL_ROUNDS,
    regime: room.regime,
    rebellionSuccessCount: room.rebellionSuccessCount,

    minPlayers: MIN_PLAYERS,
    maxPlayers: MAX_PLAYERS,

    emperorId: room.emperorId,
    players,
    central: { ...room.central },
    locals,
    localsCount: room.locals.size,

    // UI: how many locals submitted in current local phase
    localChoicesCount: room.localChoices.size,
    // logs + modals
    eventHistory: room.eventHistory,
    lastSwitchNotice: room.lastSwitchNotice,
    lastEndSummary: room.lastEndSummary
  };
}

function emitState(room) {
  io.to(room.code).emit("state", publicState(room));
}

function pushRoundLog(room, round, title, lines) {
  room.eventHistory.push({ round, title, lines });
}

// ---------- Start / Restart ----------
function startGame(room) {
  room.phase = PHASE_CENTRAL;
  room.round = 1;
  room.regime = REGIME_FEUDAL;

  room.rebellionSuccessCount = 0;
  room.central = { army: 10, treasury: 10, stability: 8 };

  room.centralChoice = null;
  room.localChoices.clear();

  room.eventHistory = [];
  room.lastSwitchNotice = null;
  room.lastEndSummary = null;
  room.roundStats = [];

  initLocals(room);

  pushRoundLog(room, 1, "游戏开始（分封制）", [
    "前 4 回合为分封制：地方可积累军力，也可发起叛乱。",
    "第 5 回合起自动切换为郡县制：地方不再能叛乱，军力不再独立增长。"
  ]);

  emitState(room);
  io.to(room.code).emit("toast", { text: "游戏开始：第 1 回合（分封制）" });
}

function restartGame(room) {
  // keep players + emperorId, reset game state
  startGame(room);
}

// ---------- Coup Swap (rebellion success) ----------
function coupSwap(room, rebelId) {
  const oldEmperorId = room.emperorId;
  room.emperorId = rebelId;

  // old emperor becomes local (if still in room)
  if (oldEmperorId && room.players.has(oldEmperorId)) {
    room.locals.set(oldEmperorId, { army: 5, morale: 6, ambition: randInt(1, 5) });
  }

  // rebel becomes central so remove from locals
  room.locals.delete(rebelId);

  // reset all locals army to 5
  for (const [id, st] of room.locals.entries()) st.army = 5;

  // new central army to 10 (treasury/stability keep current central?)
  room.central.army = 10;
}

// ---------- Snapshots for summary ----------
function snapshotRound(room, rebellionsThisRound) {
  const armies = [];
  const morales = [];
  for (const st of room.locals.values()) {
    armies.push(st.army);
    morales.push(st.morale);
  }
  const localsAvg = { army: round1(avg(armies)), morale: round1(avg(morales)) };
  const localsMin = {
    army: armies.length ? Math.min(...armies) : 0,
    morale: morales.length ? Math.min(...morales) : 0
  };
  const localsMax = {
    army: armies.length ? Math.max(...armies) : 0,
    morale: morales.length ? Math.max(...morales) : 0
  };

  room.roundStats.push({
    round: room.round,
    regime: room.regime,
    central: { ...room.central },
    localsAvg, localsMin, localsMax,
    rebellions: rebellionsThisRound
  });
}

function buildSwitchNotice(room) {
  // Summarize first 4 rounds
  const first4 = room.roundStats.filter(s => s.round >= 1 && s.round <= 4);
  const totalReb = first4.reduce((a, x) => a + (x.rebellions || 0), 0);
  const stab1 = first4[0]?.central?.stability ?? room.central.stability;
  const stab4 = first4[first4.length - 1]?.central?.stability ?? room.central.stability;

  const avgArmy1 = first4[0]?.localsAvg?.army ?? 0;
  const avgArmy4 = first4[first4.length - 1]?.localsAvg?.army ?? 0;

  const avgMorale1 = first4[0]?.localsAvg?.morale ?? 0;
  const avgMorale4 = first4[first4.length - 1]?.localsAvg?.morale ?? 0;

  const s = [];
  s.push(`叛乱尝试次数（回合 1-4）：${totalReb} 次`);
  s.push(`稳定度变化：${stab1} → ${stab4}`);
  s.push(`地方平均军力：${avgArmy1} → ${avgArmy4}`);
  s.push(`地方平均民心：${avgMorale1} → ${avgMorale4}`);

  const ifContinue = [
    "如果继续分封制：地方军力会继续独立增长，联盟/征兵会强化地方，叛乱风险会被“滚雪球”。",
    "当地方力量接近中央时，哪怕一次叛乱的成功率也会明显提高，帝国更可能分裂。"
  ];

  const whyChange = [
    "因此在第 5 回合，帝国改为郡县制：",
    "① 地方不再能叛乱；② 地方军力不再独立增长；③ 地方表达方式变为“努力执行 / 消极怠工”；④ 中央军力额外 +2。",
    "从“刀兵对抗”转为“治理成本”：执行效率、腐败、消极怠工，会变成新的风险。"
  ];

  const questions = [
    "如果你是地方：不能叛乱后，你会如何争取利益？（消极？合作？）",
    "如果你是中央：你更担心“叛乱”还是“腐败/怠工”？为什么？"
  ];

  return {
    round: 5,
    title: "帝国制度变更：郡县制",
    sections: [
      { h: "刚刚发生了什么（回合 1-4 总结）", lines: s },
      { h: "如果继续分封制，可能会怎样？", lines: ifContinue },
      { h: "为什么改为郡县制？规则如何变化？", lines: whyChange },
      { h: "给课堂的讨论问题", lines: questions }
    ]
  };
}

function buildEndSummary(room, winner, reason) {
  const last = room.roundStats[room.roundStats.length - 1];
  const lastAvgMorale = last?.localsAvg?.morale ?? "—";

  const rebTotal = room.rebellionSuccessCount;
  const stabEnd = room.central.stability;

  const phasesCompare = (() => {
    const feudal = room.roundStats.filter(x => x.regime === REGIME_FEUDAL);
    const county = room.roundStats.filter(x => x.regime === REGIME_COUNTY);
    const fReb = feudal.reduce((a, x) => a + (x.rebellions || 0), 0);
    const cReb = county.reduce((a, x) => a + (x.rebellions || 0), 0);
    const fStab = feudal.map(x => x.central.stability);
    const cStab = county.map(x => x.central.stability);
    const fRange = fStab.length ? `${Math.min(...fStab)}~${Math.max(...fStab)}` : "—";
    const cRange = cStab.length ? `${Math.min(...cStab)}~${Math.max(...cStab)}` : "—";
    return [
      `分封制阶段：叛乱尝试 ${fReb} 次；稳定度区间 ${fRange}`,
      `郡县制阶段：叛乱尝试 ${cReb} 次（理论上为 0）；稳定度区间 ${cRange}`
    ];
  })();

  const insights = [
    "分封制的优势：地方有动员能力，执行更快，但权力与军力会在地方累积，冲突更容易“炸”。",
    "郡县制的优势：把“分裂风险”降到最低，但治理成本上升——腐败、怠工会慢慢侵蚀稳定度。",
    "治理不是只靠军力：制度设计会改变冲突的形态——从“叛乱”变成“效率与治理质量”。"
  ];

  const questions = [
    "你觉得本局里中央最关键的一个决策是什么？为什么？",
    "如果你是地方，在郡县制下你会如何表达不满？这对帝国稳定有什么影响？",
    "现实世界中，为什么很多国家既需要中央集权，也需要地方自治的一部分？"
  ];

  return {
    title: `本局结局：${winner}`,
    reason,
    sections: [
      { h: "结局原因（数据）", lines: [
        `稳定度最终值：${stabEnd}`,
        `叛乱成功总数：${rebTotal}`,
        `地方平均民心（第 8 回合）：${lastAvgMorale}`
      ]},
      { h: "制度对比（过程）", lines: phasesCompare },
      { h: "这局给我们的启发", lines: insights },
      { h: "可用于课堂追问的问题", lines: questions }
    ]
  };
}

// ---------- Win Rule (Teaching version: always end at round 8) ----------
function computeWinnerAtEnd(room) {
  // 原始胜负条件（只在第8回合判定）：
  // 中央胜利：稳定度 >= 5 且 中央未被彻底击败（教学版：有中央就算存在）
  // 地方胜利：稳定度 <= 0 或 叛乱成功 >= 3 或 稳定度<5
  if (room.central.stability <= 0) return { winner: "地方胜利", reason: "稳定度 ≤ 0（治理崩溃）" };
  if (room.rebellionSuccessCount >= 3) return { winner: "地方胜利", reason: "叛乱成功累计 ≥ 3（帝国权威瓦解）" };
  if (room.central.stability >= 5) return { winner: "中央胜利", reason: "8 回合结束且稳定度 ≥ 5（帝国维持统一）" };
  return { winner: "地方胜利", reason: "8 回合结束但稳定度不足 5（统一成本过高，地方势力更占优势）" };
}

// ---------- Resolve Round ----------
function resolveRound(room) {
  const round = room.round;
  const lines = [];

  // 1) apply central choice
  const c = room.central;
  const choice = room.centralChoice || "none";

  if (choice === "tax") {
    c.treasury += 3;
    for (const st of room.locals.values()) st.morale -= 1;
    lines.push("中央【加税】：国库 +3；所有地方民心 -1");
  } else if (choice === "army") {
    c.army += 2;
    c.treasury -= 2;
    lines.push("中央【扩军】：中央军力 +2；国库 -2");
  } else if (choice === "appease") {
    c.treasury -= 2;
    for (const st of room.locals.values()) st.morale += 1;
    lines.push("中央【安抚】：所有地方民心 +1；国库 -2");
  } else {
    lines.push("中央【无作为】：无变化");
  }

  // 2) local actions
  let rebellionsThisRound = 0;

  if (room.regime === REGIME_FEUDAL) {
    for (const [id, st] of room.locals.entries()) {
      const lc = room.localChoices.get(id) || "obey";
      const name = room.players.get(id)?.name ?? "地方";

      if (lc === "obey") {
        lines.push(`地方【${name}】执行命令：无变化`);
      } else if (lc === "draft") {
        st.army += 2;
        st.morale -= 1;
        lines.push(`地方【${name}】自主征兵：军力 +2；民心 -1`);
      } else if (lc === "ally") {
        st.army += 1;
        lines.push(`地方【${name}】秘密联盟：军力 +1`);
      } else if (lc === "rebel") {
        rebellionsThisRound += 1;
        const p = st.army / (st.army + c.army);
        const roll = Math.random();
        const success = roll < p;

        const pct = Math.round(p * 100);
        const rollPct = Math.round(roll * 100);
        if (success) {
          room.rebellionSuccessCount += 1;
          lines.push(`🔥 地方【${name}】发起叛乱【成功】！成功率 ${pct}%（掷骰 ${rollPct}%）→ 政权更替`);
          coupSwap(room, id);
        } else {
          st.army = Math.max(1, Math.floor(st.army / 2));
          st.morale -= 2;
          lines.push(`❌ 地方【${name}】发起叛乱【失败】！成功率 ${pct}%（掷骰 ${rollPct}%）→ 军力减半；民心 -2`);
        }
      }
    }
  } else {
    // county regime: locals can only "work" or "slack"
    for (const [id, st] of room.locals.entries()) {
      const lc = room.localChoices.get(id) || "work";
      const name = room.players.get(id)?.name ?? "地方";

      if (lc === "work") {
        st.morale += 1;
        lines.push(`地方【${name}】努力执行：民心 +1`);
      } else if (lc === "slack") {
        c.stability -= 1;
        lines.push(`地方【${name}】消极怠工：帝国稳定度 -1`);
      }
    }

    // county special events: 30% chance each round
    if (Math.random() < 0.3) {
      const eventPick = Math.random() < 0.5 ? "corrupt" : "localNeg";
      if (eventPick === "corrupt") {
        c.treasury -= 2;
        lines.push("⚠ 郡县制特殊事件：官员腐败（中央国库 -2）");
      } else {
        c.stability -= 1;
        lines.push("⚠ 郡县制特殊事件：地方消极（稳定度 -1）");
      }
    }
  }

  // 3) clamp + sanity
  c.army = clamp(c.army, 0, 30);
  c.treasury = clamp(c.treasury, -30, 30);
  c.stability = clamp(c.stability, -30, 30);

  for (const st of room.locals.values()) {
    st.army = clamp(st.army, 0, 30);
    st.morale = clamp(st.morale, -30, 30);
  }

  // 4) log round
  pushRoundLog(room, round, `第 ${round} 回合结算（${room.regime}）`, lines);

  // 5) snapshot for summary
  snapshotRound(room, rebellionsThisRound);

  // 6) advance round / phase
  room.centralChoice = null;
  room.localChoices.clear();

  // if round 4 finished, next is round 5 -> switch regime
  if (room.round === 4) {
    room.round = 5;
    room.regime = REGIME_COUNTY;
    room.phase = PHASE_CENTRAL;

    // switch rules immediate effect:
    room.central.army += 2;

    // clear and emit switch notice
    room.lastSwitchNotice = buildSwitchNotice(room);
    io.to(room.code).emit("switchNotice", room.lastSwitchNotice);

    // also log
    pushRoundLog(room, 5, "制度切换提示", [
      "帝国制度变更：郡县制（第 5 回合开始生效）",
      "规则变化：地方不能再叛乱；地方军力不再独立增长；地方行动变为“努力执行/消极怠工”；中央军力额外 +2。"
    ]);

    emitState(room);
    return;
  }

  // if round < 8: continue to next round
  if (room.round < TOTAL_ROUNDS) {
    room.round += 1;
    room.phase = PHASE_CENTRAL;
    emitState(room);
    return;
  }

  // round 8 finished -> end
  const { winner, reason } = computeWinnerAtEnd(room);
  room.phase = PHASE_ENDED;

  room.lastEndSummary = buildEndSummary(room, winner, `结局原因：${reason}`);
  io.to(room.code).emit("endSummary", room.lastEndSummary);

  pushRoundLog(room, 8, "游戏结束", [
    `结果：${winner}`,
    `原因：${reason}`,
    "打开结局弹窗查看“启发总结”和“课堂追问”。"
  ]);

  emitState(room);
}

// ---------- Phase control ----------
function beginCentralIfNeeded(room) {
  // central stage always before local stage each round
  if (room.phase === PHASE_CENTRAL) return;
  room.phase = PHASE_CENTRAL;
}

function beginLocal(room) {
  room.phase = PHASE_LOCAL;
}

// ---------- Socket Events ----------
io.on("connection", (socket) => {
  socket.on("joinRoom", ({ roomCode, name }) => {
    const code = String(roomCode || "").trim().toUpperCase();
    const playerName = String(name || "").trim().slice(0, 16) || "玩家";
    if (!code) return;

    const room = ensureRoom(code);

    // if new join and room full
    if (!room.players.has(socket.id) && room.players.size >= MAX_PLAYERS) {
      socket.emit("joinRejected", { reason: "房间已满（最多 8 人）" });
      return;
    }

    room.players.set(socket.id, { id: socket.id, name: playerName });
    if (!room.emperorId) room.emperorId = socket.id;

    // if game already started, ensure locals has this player if not emperor
    if (room.phase !== PHASE_LOBBY && socket.id !== room.emperorId) {
      if (!room.locals.has(socket.id)) {
        room.locals.set(socket.id, { army: 5, morale: 6, ambition: randInt(1, 5) });
      }
    }

    socket.join(code);
    emitState(room);
    socket.emit("toast", { text: `已加入房间 ${code}` });
  });

  socket.on("leaveRoom", ({ roomCode }) => {
    const code = String(roomCode || "").trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return;

    room.players.delete(socket.id);
    room.locals.delete(socket.id);
    room.localChoices.delete(socket.id);

    // if emperor left, reassign emperor if possible
    if (room.emperorId === socket.id) {
      const next = room.players.keys().next().value || null;
      room.emperorId = next;
    }

    socket.leave(code);

    // if empty, delete room
    if (room.players.size === 0) {
      rooms.delete(code);
      return;
    }

    emitState(room);
  });

  socket.on("startGame", ({ roomCode }) => {
    const code = String(roomCode || "").trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return;
    if (socket.id !== room.emperorId) return;

    if (room.players.size < MIN_PLAYERS) {
      socket.emit("toast", { text: `至少需要 ${MIN_PLAYERS} 人才能开始` });
      return;
    }
    startGame(room);
  });

  socket.on("restartGame", ({ roomCode }) => {
    const code = String(roomCode || "").trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return;
    if (socket.id !== room.emperorId) return;
    restartGame(room);
  });

  socket.on("chooseCentral", ({ roomCode, choice }) => {
    const code = String(roomCode || "").trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return;
    if (room.phase !== PHASE_CENTRAL) return;
    if (socket.id !== room.emperorId) return;

    const key = String(choice || "none");
    room.centralChoice = key;

    const labelMap = {
      tax: "加税",
      army: "扩军",
      appease: "安抚",
      none: "无作为"
    };
    socket.emit("choiceAck", { phase: "central", choice: key, label: labelMap[key] || key });

    // move to local phase
    beginLocal(room);
    emitState(room);
  });

  socket.on("chooseLocal", ({ roomCode, choice }) => {
    const code = String(roomCode || "").trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return;
    if (room.phase !== PHASE_LOCAL) return;
    if (socket.id === room.emperorId) return;
    if (!room.locals.has(socket.id)) return;

    // enforce regime allowed choices
    const key = String(choice || "");
    const allowedFeudal = new Set(["obey", "draft", "ally", "rebel"]);
    const allowedCounty = new Set(["work", "slack"]);

    let finalKey = key;
    if (room.regime === REGIME_FEUDAL) {
      if (!allowedFeudal.has(finalKey)) finalKey = "obey";
    } else {
      if (!allowedCounty.has(finalKey)) finalKey = "work";
    }

    room.localChoices.set(socket.id, finalKey);

    const labelMap = {
      obey: "执行命令",
      draft: "自主征兵",
      ally: "秘密联盟",
      rebel: "发起叛乱",
      work: "努力执行",
      slack: "消极怠工"
    };
    socket.emit("choiceAck", { phase: "local", choice: finalKey, label: labelMap[finalKey] || finalKey });

    // if all locals submitted -> resolve
    if (room.localChoices.size >= room.locals.size) {
      resolveRound(room);
    } else {
      emitState(room);
    }
  });

  socket.on("disconnect", () => {
    // remove from any rooms
    for (const room of rooms.values()) {
      if (!room.players.has(socket.id)) continue;

      const code = room.code;
      room.players.delete(socket.id);
      room.locals.delete(socket.id);
      room.localChoices.delete(socket.id);

      if (room.emperorId === socket.id) {
        const next = room.players.keys().next().value || null;
        room.emperorId = next;
      }

      if (room.players.size === 0) rooms.delete(code);
      else emitState(room);
    }
  });
});

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});