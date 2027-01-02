import { useAccount } from "./access.js";
import { administration } from "./administration.js";
import { standings } from "./standings.js";

// Loaded only on account servers. The game starts after the
// browser has returned its HttpOnly cookie to the session endpoint.
type Page = "login" | "register" | "reset-password" | "change-password";
type Session = { id: string; account: { id: string; username: string; displayName: string; role: string } };
type Status = { registration: "invite" | "open" | "closed"; session: Session | null };
type Device = { id: string; current: boolean; remembered: boolean; createdAt: number; lastSeenAt: number };
let registration: Status["registration"];
let current: Session | null = null;
let leaving = false;

const screen = document.createElement("div");
screen.id = "auth-screen";
screen.innerHTML = `
  <div class="realm-title">
    <div class="royal-mark"><svg aria-hidden="true"><use href="/icons.svg#king"/></svg></div>
    Crownfront
  </div>
  <div class="account-card" role="main" aria-labelledby="auth-title">
    <p role="status">Checking your session…</p>
  </div>`;
document.body.append(screen);
const card = screen.querySelector<HTMLElement>(".account-card")!;
const panel = document.createElement("dialog");
panel.id = "account-panel";
panel.className = "account-card";
panel.setAttribute("aria-labelledby", "panel-title");
panel.onclose = () => panel.replaceChildren();

function leave(message: string) {
  if (leaving) return;
  leaving = true;
  sessionStorage.setItem("crownfront.notice", message);
  location.reload();
}

async function request<T>(path: string, body?: object, passive = false): Promise<T> {
  const headers = new Headers();
  if (passive) headers.set("X-Crownfront-Passive", "1");
  if (current) headers.set("X-Crownfront-Session", current.id);
  if (body) {
    headers.set("Content-Type", "application/json");
    headers.set("X-Crownfront", "1");
  }
  const response = await fetch("/api/auth/" + path, {
    method: body ? "POST" : "GET", headers, body: JSON.stringify(body),
    credentials: "same-origin", cache: "no-store",
  });
  const result = await response.json();
  if (response.status === 401 && current) leave("Your session ended. Please sign in again.");
  if (!response.ok) {
    if (response.status === 400 && path === "reset-password") throw new Error("Check the recovery code or request a new one.");
    if (response.status === 400 && path === "change-password") throw new Error("Check your current password and try again.");
    throw new Error(result.error || "Account request failed.");
  }
  return result;
}

function report(container: HTMLElement, error: unknown) {
  container.querySelector('[role="alert"]')!.textContent = error instanceof Error && !(error instanceof TypeError)
    ? error.message : "Unable to reach Crownfront. Please try again.";
}

// Only static labels and markup go into these templates. Account values and
// server messages are assigned through textContent or input.value.
function passwordField(name: string, label: string, fresh = false) {
  return `<div>
    <label for="auth-${name}">${label}</label>
    <div class="password-line">
      <input id="auth-${name}" name="${name}" type="password" autocomplete="${fresh ? "new" : "current"}-password" required>
      <button type="button" aria-label="Show ${label.toLowerCase()}" aria-pressed="false">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
          <path d="M2 12Q12 -2 22 12Q12 26 2 12Z"/><circle cx="12" cy="12" r="3"/>
          <path class="slash" d="M3 3L21 21"/>
        </svg>
      </button>
    </div>
  </div>`;
}

const titles = { login: "Sign in", register: "Create account", "reset-password": "Reset password", "change-password": "Change password" };
const closeButton = '<button type="button" class="account-close" aria-label="Close account">×</button>';

function showForm(page: Page, notice = "", username = "") {
  const login = page === "login";
  const register = page === "register";
  const reset = page === "reset-password";
  const change = page === "change-password";
  const container = change ? panel : card;
  const invitation = register && registration === "invite";
  container.innerHTML = `
    ${change ? closeButton : ""}
    <h1 id="${change ? "panel" : "auth"}-title" tabindex="-1">${titles[page]}</h1>
    <p role="status"></p>
    ${reset ? "<p>Ask your playtest administrator for a one-time recovery code. It expires in 15 minutes.</p>" : ""}
    <form method="post">
      ${login || register ? `<div>
        <label for="auth-user">Username</label>
        <input id="auth-user" name="username" autocomplete="username" maxlength="20" autocapitalize="none" spellcheck="false" required>
        ${register ? "<p>3–20 letters (A–Z), digits, underscores or hyphens.</p>" : ""}
      </div>` : ""}
      ${invitation || reset ? `<div>
        <label for="auth-code">${reset ? "Recovery" : "Invitation"} code</label>
        <input id="auth-code" name="code" autocomplete="off" spellcheck="false" autocapitalize="none" required>
      </div>` : ""}
      ${login || change ? passwordField("password", change ? "Current password" : "Password") : ""}
      ${login ? `<div class="account-row">
        <label><input type="checkbox" name="remember">Remember me</label>
        <button type="button" id="forgot">Forgot password?</button>
      </div>` : `<div>
        ${passwordField("newPassword", register ? "Password" : "New password", true)}
        <p>Use 15–128 characters.</p>
      </div>
      ${passwordField("confirm", "Confirm password", true)}`}
      <p role="alert"></p>
      <button type="submit" class="primary">${titles[page]}</button>
    </form>
    ${login && registration === "closed" ? "" : `<div class="account-foot">
      ${login ? (registration === "invite" ? "Have an invitation?" : "New to Crownfront?") : ""}
      <button type="button" id="switch-form">${login ? "Create account" : change ? "Back to account" : "Back to sign in"}</button>
    </div>`}`;
  container.querySelector('[role="status"]')!.textContent = notice;
  const form = container.querySelector("form")!;
  const user = form.querySelector<HTMLInputElement>("[name=username]");
  if (user) user.value = username;
  container.querySelector(".account-close")?.addEventListener("click", () => panel.close());
  container.querySelector("#forgot")?.addEventListener("click", () => showForm("reset-password"));
  container.querySelector("#switch-form")?.addEventListener("click", () =>
    change ? showAccount() : showForm(login ? "register" : "login", "", user?.value));
  for (const button of form.querySelectorAll<HTMLButtonElement>(".password-line button")) {
    button.onclick = () => {
      const input = button.previousElementSibling as HTMLInputElement;
      input.type = input.type === "password" ? "text" : "password";
      button.setAttribute("aria-pressed", String(input.type === "text"));
    };
  }
  container.scrollTop = 0;
  container.querySelector("h1")!.focus();
  form.onsubmit = async event => {
    event.preventDefault();
    const data = new FormData(form);
    const name = user?.value.trim() ?? "";
    const password = String(data.get("password"));
    const newPassword = String(data.get("newPassword"));
    const code = String(data.get("code")).trim();
    const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
    if (submit.disabled) return;
    container.querySelector('[role="alert"]')!.textContent = "";
    container.querySelector('[role="status"]')!.textContent = "";
    const buttons = container.querySelectorAll("button");
    buttons.forEach(button => button.disabled = true);
    try {
      if (login) {
        const { session } = await request<{ session: Session }>("login", { username: name, password, remember: data.has("remember") });
        const status = await request<Status>("session");
        if (status.session?.id !== session.id) throw new Error("Allow cookies for this site, then sign in again.");
        await enter(session);
        return;
      }
      if (register && !/^[a-zA-Z0-9_-]{3,20}$/.test(name)) throw new Error("Check the username format.");
      const length = Array.from(newPassword).length;
      if (length < 15 || length > 128) throw new Error("Use 15–128 characters for your password.");
      if (newPassword !== data.get("confirm")) throw new Error("The passwords don’t match.");
      if (change && newPassword === password) throw new Error("Choose a different password from your current one.");
      if (register) {
        await request(page, { username: name, password: newPassword, code: invitation ? code : undefined });
        showForm("login", "Account created. Sign in to play.", name);
      } else if (reset) {
        await request(page, { code, newPassword });
        showForm("login", "Password reset. Sign in with your new password.");
      } else {
        await request(page, { password, newPassword });
        leave("Password changed. Sign in again on each device.");
      }
    } catch (error) {
      if (form.isConnected) report(container, error);
    } finally {
      buttons.forEach(button => button.disabled = false);
    }
  };
}

async function signOut(button: HTMLButtonElement, device?: Device, everyone = false) {
  if (everyone && !confirm("Sign out on every device, including this one?")) return;
  button.disabled = true;
  try {
    if (device && !device.current) {
      await request("revoke", { id: device.id });
      if (button.isConnected) showAccount("Session signed out.");
    } else {
      await request(everyone ? "logout-all" : "logout", {});
      leave(everyone ? "Signed out on all devices." : "Signed out.");
    }
  } catch (error) {
    if (button.isConnected) {
      report(panel, error);
      button.disabled = false;
    }
  }
}

async function showAccount(notice = "") {
  if (!current) return;
  const { account } = current;
  panel.innerHTML = `${closeButton}
    <h1 id="panel-title" tabindex="-1"></h1>
    <p class="account-role">${account.role === "admin" ? "Administrator" : "Player"}</p>
    <button class="secondary" id="my-profile">My ranked profile</button>
    ${account.role === "admin" ? '<button class="secondary" id="manage-players">Account administration</button>' : ""}
    <div class="account-row">
      <button id="change-password">Change password</button>
      <button id="sign-out">Sign out</button>
    </div>
    <h2>Active sessions</h2>
    <p role="alert"></p>
    <p role="status"></p>
    <div class="device-list">Loading sessions…</div>
    <div class="account-foot"><button id="sign-out-all">Sign out on all devices</button></div>`;
  const title = panel.querySelector("h1")!;
  title.textContent = account.displayName;
  panel.querySelector<HTMLButtonElement>("#my-profile")!.onclick = () => standings(panel, request, showAccount);
  panel.querySelector('[role="status"]')!.textContent = notice;
  panel.querySelector<HTMLButtonElement>(".account-close")!.onclick = () => panel.close();
  panel.querySelector<HTMLButtonElement>("#change-password")!.onclick = () => showForm("change-password");
  panel.querySelector("#manage-players")?.addEventListener("click", () => administration(panel, request, showAccount));
  const logout = panel.querySelector<HTMLButtonElement>("#sign-out")!;
  const all = panel.querySelector<HTMLButtonElement>("#sign-out-all")!;
  logout.onclick = () => signOut(logout);
  all.onclick = () => signOut(all, undefined, true);
  if (!panel.open) panel.showModal();
  title.focus();
  const list = panel.querySelector(".device-list")!;
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  try {
    const { sessions } = await request<{ sessions: Device[] }>("sessions");
    if (!list.isConnected) return;
    if (!sessions.some(d => d.current && d.id === current?.id)) return leave("Your session changed.");
    list.replaceChildren();
    for (const device of sessions) {
      const row = document.createElement("div");
      row.className = "account-row";
      row.innerHTML = `<div>
        <strong>${device.current ? "This browser" : "Other session"}${device.remembered ? " · Remembered" : ""}</strong>
        <p>Signed in ${date.format(device.createdAt)}<br>Last active ${date.format(device.lastSeenAt)}</p>
      </div>`;
      if (!device.current) {
        const button = document.createElement("button");
        button.textContent = "Sign out";
        button.setAttribute("aria-label", "Sign out session from " + date.format(device.createdAt));
        button.onclick = () => signOut(button, device);
        row.append(button);
      }
      list.append(row);
    }
  } catch (error) {
    if (!list.isConnected) return;
    list.replaceChildren();
    report(panel, error);
  }
}

// Drop the tab's reconnect shortcut when changing accounts. The server
// independently checks ownership on every reconnect.
function selectProfile(session: Session | null) {
  const key = "crownfront.profile";
  if (!session || sessionStorage.getItem(key) !== session.account.id) {
    sessionStorage.removeItem("crownfront.seat");
    sessionStorage.removeItem("crownfront.name");
    sessionStorage.removeItem(key);
    if (session) {
      sessionStorage.setItem(key, session.account.id);
    }
  }
}

function watchSession() {
  let active = false;
  let checking = false;
  const activity = () => { active = true; };
  document.addEventListener("pointerdown", activity);
  document.addEventListener("keydown", activity);
  async function check() {
    if (checking || leaving || document.hidden) return;
    checking = true;
    try {
      const status = await request<Status>("session", undefined, !active);
      active = false;
      if (status.session?.id !== current?.id) leave("Your session ended. Please sign in again.");
    } catch {
      // A temporary network interruption does not mean the user signed out.
    } finally {
      checking = false;
    }
  }
  document.addEventListener("visibilitychange", check);
  window.addEventListener("focus", check);
  window.addEventListener("pageshow", check);
  window.setInterval(check, 60_000);
  return check;
}

async function enter(session: Session) {
  selectProfile(session);
  current = session;
  const button = document.createElement("button");
  button.id = "account-button";
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-label", "Account settings for " + session.account.username);
  button.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
    <circle cx="12" cy="12" r="10"/><circle cx="12" cy="9" r="3.4"/><path d="M5 19Q12 9 19 19"/>
    </svg><span></span>`;
  button.querySelector("span")!.textContent = session.account.displayName;
  button.onclick = () => showAccount();
  document.querySelector("header nav")!.append(button);
  const leaderboard = document.createElement("button");
  leaderboard.id = "leaderboard";
  leaderboard.setAttribute("aria-haspopup", "dialog");
  leaderboard.innerHTML = '<svg aria-hidden="true"><use href="/icons.svg#flag"/></svg>Leaderboard';
  leaderboard.onclick = () => standings(panel, request);
  document.getElementById("ranked")!.after(leaderboard);
  document.body.append(panel);
  document.body.classList.remove("signed-out");
  screen.hidden = true;
  try {
    useAccount({
      name: session.account.displayName, sessionId: session.id, check: watchSession(),
      expired: () => leave("Your session ended. Please sign in again."),
    });
    await import("./main.js");
    screen.remove();
  } catch {
    document.body.classList.add("signed-out");
    screen.hidden = false;
    card.innerHTML = '<p role="alert">Could not load the game.</p><button class="primary">Try again</button>';
    card.querySelector("button")!.onclick = () => location.reload();
  }
}

async function start() {
  try {
    const status = await request<Status>("session");
    registration = status.registration;
    const notice = sessionStorage.getItem("crownfront.notice");
    sessionStorage.removeItem("crownfront.notice");
    if (status.session) return await enter(status.session);
    selectProfile(null);
    showForm("login", notice ?? "");
  } catch (error) {
    card.innerHTML = '<p role="alert"></p><button class="primary">Try again</button>';
    report(card, error);
    card.querySelector("button")!.onclick = () => location.reload();
  }
}

void start();
