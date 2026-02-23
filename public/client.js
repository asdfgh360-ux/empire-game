const socket = io();

let currentRoom = "";
let meId = "";
let lastRoundSeen = 0;
let myCentralPicked = false;
let myLocalPicked = false;

const el = (id) => document.getElementById(id);

const nameInput = el("nameInput");
const roomInput = el("roomInput");
const joinBtn = el("joinBtn");
const leaveBtn = el("leaveBtn");
const startBtn = el("startBtn");

const playerList = el("playerList");

const roomPill = el("roomPill");
const rolePill = el("rolePill");
const phasePill = el("phasePill");
const roundPill = el("roundPill");

const regimeTag = el("regimeTag");
const regimeText = el("regimeText");
const rebellionTag = el("rebellionTag");

const centralNameTag = el("centralNameTag");
const cArmyVal = el("cArmyVal");
const cTreVal = el("cTreVal");
const cStaVal = el("cStaVal");
const cArmyBar = el("cArmyBar");
const cTreBar = el("cTreBar");
const cStaBar = el("cStaBar");
const centralWait = el("centralWait");

const localsTag = el("localsTag");
const localsGrid = el("localsGrid");
const localWait = el("localWait");

const localFeudal = el("localFeudal");
const localCounty = el("localCounty");

const eventsBox = el("eventsBox");

// Modals
const switchModal = el("switchModal");
const switchTitle = el("switchTitle");
const switchSub = el("switchSub");
const switchContent = el("switchContent");
const switchContinueBtn = el("switchContinueBtn");

const endModal = el("endModal");
const endTitle = el("endTitle");
const endReason = el("endReason");
const endContent = el("endContent");
const endCloseBtn = el("endCloseBtn");
const endRestartBtn = el("endRestartBtn");

const toastEl = el("toast");
let toastTimer = null;

function showToast(text) {
  toastEl.textContent = text;
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 1600);
}

function setBar(barEl, value) {
  // value may be -30..30
  const pct = Math.max(0, Math.min(100, ((value + 30) / 60) * 100));
  barEl.style.width = pct + "%";
}

function clearSelectedButtons(scopeEl) {
  scopeEl.querySelectorAll(".btn.selected").forEach(b => b.classList.remove("selected"));
}

function lockButtons(scopeEl, lock) {
  scopeEl.querySelectorAll("button").forEach(b => {
    if (lock) b.disabled = true;
  });
}

function enableButtons(scopeEl) {
  scopeEl.querySelectorAll("button").forEach(b => (b.disabled = false));
}

function renderEventHistory(history) {
  eventsBox.innerHTML = "";
  history.forEach(block => {
    const wrap = document.createElement("div");
    wrap.className = "eventRound";
    const t = document.createElement("div");
    t.className = "eventTitle";
    t.textContent = `第 ${block.round} 回合 · ${block.title}`;
    wrap.appendChild(t);

    (block.lines || []).forEach(line => {
      const p = document.createElement("div");
      p.className = "eventLine";
      p.textContent = line;
      wrap.appendChild(p);
    });

    eventsBox.appendChild(wrap);
  });

  // keep scroll at bottom automatically
  eventsBox.scrollTop = eventsBox.scrollHeight;
}

function renderModalSections(container, sections) {
  container.innerHTML = "";
  (sections || []).forEach(sec => {
    const box = document.createElement("div");
    box.className = "modalSection";
    const h = document.createElement("h3");
    h.textContent = sec.h || "";
    box.appendChild(h);
    (sec.lines || []).forEach(line => {
      const div = document.createElement("div");
      div.className = "li";
      div.textContent = "• " + line;
      box.appendChild(div);
    });
    container.appendChild(box);
  });
}

function setPhaseText(phase) {
  if (phase === "lobby") return "未开始";
  if (phase === "central") return "中央阶段";
  if (phase === "local") return "地方阶段";
  if (phase === "ended") return "已结束";
  return phase;
}

function resetPickFlagsOnRoundChange(newRound) {
  if (newRound !== lastRoundSeen) {
    myCentralPicked = false;
    myLocalPicked = false;
    lastRoundSeen = newRound;
    // clear selected state in UI
    clearSelectedButtons(el("centralActions"));
    clearSelectedButtons(el("localActions"));
  }
}

socket.on("connect", () => {
  meId = socket.id;
});

joinBtn.addEventListener("click", () => {
  const name = nameInput.value.trim() || "玩家";
  const roomCode = roomInput.value.trim() || "A123";
  currentRoom = roomCode.toUpperCase();
  socket.emit("joinRoom", { roomCode: currentRoom, name });
});

leaveBtn.addEventListener("click", () => {
  if (!currentRoom) return;
  socket.emit("leaveRoom", { roomCode: currentRoom });
  currentRoom = "";
  leaveBtn.disabled = true;
  startBtn.disabled = true;
});

startBtn.addEventListener("click", () => {
  if (!currentRoom) return;
  socket.emit("startGame", { roomCode: currentRoom });
});

switchContinueBtn.addEventListener("click", () => {
  switchModal.classList.add("hidden");
});

endCloseBtn.addEventListener("click", () => {
  endModal.classList.add("hidden");
});

endRestartBtn.addEventListener("click", () => {
  if (!currentRoom) return;
  socket.emit("restartGame", { roomCode: currentRoom });
  endModal.classList.add("hidden");
});

// action buttons
document.querySelectorAll("[data-central]").forEach(btn => {
  btn.addEventListener("click", () => {
    if (!currentRoom) return;
    const choice = btn.getAttribute("data-central");
    socket.emit("chooseCentral", { roomCode: currentRoom, choice });
  });
});

document.querySelectorAll("[data-local]").forEach(btn => {
  btn.addEventListener("click", () => {
    if (!currentRoom) return;
    const choice = btn.getAttribute("data-local");
    socket.emit("chooseLocal", { roomCode: currentRoom, choice });
  });
});

socket.on("toast", ({ text }) => {
  if (text) showToast(text);
});

socket.on("joinRejected", ({ reason }) => {
  showToast(reason || "加入失败");
});

socket.on("choiceAck", ({ phase, label }) => {
  // visual confirm
  showToast(`✅ 已选择：${label || ""}`);

  if (phase === "central") {
    myCentralPicked = true;
    const actions = el("centralActions");
    clearSelectedButtons(actions);
    // select the clicked label roughly by matching dataset
    actions.querySelectorAll("[data-central]").forEach(b => {
      if ((label || "").includes(b.textContent.split("（")[0])) b.classList.add("selected");
    });
    // lock
    actions.querySelectorAll("button").forEach(b => (b.disabled = true));
  } else if (phase === "local") {
    myLocalPicked = true;
    const actions = el("localActions");
    clearSelectedButtons(actions);
    // best effort: mark the one with matching label prefix
    actions.querySelectorAll("[data-local]").forEach(b => {
      const prefix = b.textContent.split("（")[0];
      if ((label || "").includes(prefix)) b.classList.add("selected");
    });
    actions.querySelectorAll("button").forEach(b => (b.disabled = true));
  }
});

socket.on("switchNotice", (notice) => {
  if (!notice) return;
  switchTitle.textContent = notice.title || "帝国制度变更：郡县制";
  switchSub.textContent = `第 ${notice.round || 5} 回合开始生效`;
  renderModalSections(switchContent, notice.sections || []);
  switchModal.classList.remove("hidden");
});

socket.on("endSummary", (summary) => {
  if (!summary) return;
  endTitle.textContent = summary.title || "本局结局";
  endReason.textContent = summary.reason || "";
  renderModalSections(endContent, summary.sections || []);
  endModal.classList.remove("hidden");
});

socket.on("state", (state) => {
  if (!state) return;

  // pills
  roomPill.textContent = `房间：${state.code || "—"}`;
  roundPill.textContent = `回合：${state.round || 0}/${state.totalRounds || 8}`;
  phasePill.textContent = `阶段：${setPhaseText(state.phase)}`;

  const isEmperor = state.emperorId && state.emperorId === meId;
  const roleText = !state.emperorId ? "—" : (isEmperor ? "中央（皇帝）" : "地方");
  rolePill.textContent = `身份：${roleText}`;

  // allow buttons in lobby
  currentRoom = state.code || currentRoom;
  leaveBtn.disabled = !currentRoom;

  // players
  playerList.innerHTML = "";
  (state.players || []).forEach(p => {
    const row = document.createElement("div");
    row.className = "playerItem";
    const left = document.createElement("div");
    left.className = "name";
    left.textContent = p.name;
    const right = document.createElement("div");
    right.className = "tag";
    right.textContent = p.role;
    row.appendChild(left);
    row.appendChild(right);
    playerList.appendChild(row);
  });

  // start button enable only emperor in lobby
  if (state.phase === "lobby") {
    startBtn.disabled = !isEmperor || (state.players || []).length < state.minPlayers;
  } else {
    startBtn.disabled = true;
  }

  // regime
  regimeTag.textContent = state.regime || "—";
  regimeText.textContent = state.regime || "—";
  rebellionTag.textContent = `叛乱成功：${state.rebellionSuccessCount ?? 0}`;

  // central
  const centralName = (state.players || []).find(p => p.id === state.emperorId)?.name || "—";
  centralNameTag.textContent = centralName;

  cArmyVal.textContent = state.central?.army ?? "—";
  cTreVal.textContent = state.central?.treasury ?? "—";
  cStaVal.textContent = state.central?.stability ?? "—";
  setBar(cArmyBar, state.central?.army ?? 0);
  setBar(cTreBar, state.central?.treasury ?? 0);
  setBar(cStaBar, state.central?.stability ?? 0);

  // events
  renderEventHistory(state.eventHistory || []);

  // round change => reset choice UI
  resetPickFlagsOnRoundChange(state.round || 0);

  // locals
  localsTag.textContent = `地方：${state.localsCount ?? 0} 人（已提交：${state.localChoicesCount ?? 0}/${state.localsCount ?? 0}）`;

  localsGrid.innerHTML = "";
  (state.locals || []).forEach(l => {
    const card = document.createElement("div");
    card.className = "localCard";

    const header = document.createElement("div");
    header.className = "localHeader";

    const n = document.createElement("div");
    n.className = "localName";
    n.textContent = l.name;

    const meta = document.createElement("div");
    meta.className = "localMeta";
    meta.textContent = `野心 ${l.ambition}`;

    header.appendChild(n);
    header.appendChild(meta);

    const armyLabel = document.createElement("div");
    armyLabel.className = "statLabel";
    armyLabel.textContent = `军力 ${l.army}`;

    const armyBar = document.createElement("div");
    armyBar.className = "bar";
    const armyFill = document.createElement("div");
    armyFill.className = "barFill";
    armyFill.style.width = Math.max(0, Math.min(100, ((l.army + 30) / 60) * 100)) + "%";
    armyBar.appendChild(armyFill);

    const moraleLabel = document.createElement("div");
    moraleLabel.className = "statLabel";
    moraleLabel.style.marginTop = "10px";
    moraleLabel.textContent = `民心 ${l.morale}`;

    const moraleBar = document.createElement("div");
    moraleBar.className = "bar";
    const moraleFill = document.createElement("div");
    moraleFill.className = "barFill";
    moraleFill.style.width = Math.max(0, Math.min(100, ((l.morale + 30) / 60) * 100)) + "%";
    moraleBar.appendChild(moraleFill);

    card.appendChild(header);
    card.appendChild(armyLabel);
    card.appendChild(armyBar);
    card.appendChild(moraleLabel);
    card.appendChild(moraleBar);

    localsGrid.appendChild(card);
  });

  // show correct local action set by regime
  if (state.regime === "分封制") {
    localFeudal.style.display = "flex";
    localCounty.style.display = "none";
  } else {
    localFeudal.style.display = "none";
    localCounty.style.display = "flex";
  }

  // Enable/disable action buttons based on phase & role
  const centralActions = el("centralActions");
  const localActions = el("localActions");

  // default: disable all, then selectively enable
  centralActions.querySelectorAll("button").forEach(b => (b.disabled = true));
  localActions.querySelectorAll("button").forEach(b => (b.disabled = true));

  if (state.phase === "central") {
    centralWait.textContent = isEmperor ? (myCentralPicked ? "你已提交，本回合等待地方行动…" : "请中央选择一个行动") : "等待中央决策…";
    localWait.textContent = "等待进入地方阶段…";

    if (isEmperor && !myCentralPicked) {
      centralActions.querySelectorAll("button").forEach(b => (b.disabled = false));
    }
  } else if (state.phase === "local") {
    centralWait.textContent = "中央已提交，等待地方行动…";
    const isLocal = !isEmperor;
    localWait.textContent = isLocal ? (myLocalPicked ? "你已提交，等待其他地方…" : "请选择你的地方行动") : "等待地方全部提交…";

    if (!isEmperor && !myLocalPicked) {
      localActions.querySelectorAll("button").forEach(b => (b.disabled = false));
    }
  } else if (state.phase === "ended") {
    centralWait.textContent = "游戏已结束。";
    localWait.textContent = "游戏已结束。";
  } else {
    centralWait.textContent = "等待开始…";
    localWait.textContent = "等待开始…";
  }
});