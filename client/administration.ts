import type { AdminChange, AdminOverview, AdminResult, PlayerSummary } from "../shared/admin.js";

type Request = <T>(path: string, body?: object) => Promise<T>;
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

function confirmation(change: AdminChange) {
  switch (change.action) {
    case "suspend": return change.player + " is suspended.";
    case "restore": return change.player + " can sign in again.";
    case "sign-out": return change.player + " was signed out on all devices.";
    case "revoke-session": return "Signed out one session for " + change.player + ".";
    case "revoke-invitation": return "Invitation #" + change.invitationId + " revoked.";
    default: return "";
  }
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function button(label: string, click: () => void) {
  const control = element("button", label);
  control.type = "button";
  control.onclick = click;
  return control;
}

// The dialog owns this view. Closing it discards the directory, confirmations
// and any newly issued code. No codes or administrator passwords go into storage.
export function administration(panel: HTMLDialogElement, request: Request, back: () => void) {
  let page: "players" | "invitations" = "players";
  let search = "";
  let expanded = "";
  const failure = (error: unknown) => error instanceof Error && !(error instanceof TypeError)
    ? error.message : "Could not reach the server. Please try again.";

  function screen(title: string, cancel: () => void, label = "Back to account") {
    panel.innerHTML = `
      <button class="account-close" aria-label="Close administration">×</button>
      <h1 id="panel-title" tabindex="-1"></h1>
      <section class="administration"></section>
      <div class="account-foot"><button></button></div>`;
    const heading = panel.querySelector("h1")!;
    heading.textContent = title;
    const footer = panel.querySelector<HTMLButtonElement>(".account-foot button")!;
    footer.textContent = label;
    footer.onclick = cancel;
    panel.querySelector<HTMLButtonElement>(".account-close")!.onclick = () => panel.close();
    panel.scrollTop = 0;
    heading.focus();
    return panel.querySelector<HTMLElement>(".administration")!;
  }

  function showCode(result: Extract<AdminResult, { code: string }>, title: string) {
    const content = screen(title, () => load(), "Done");
    const input = document.createElement("input");
    input.readOnly = true;
    input.autocomplete = "off";
    input.setAttribute("aria-label", "One-time code");
    input.value = result.code;
    input.onclick = () => input.select();
    const copy = button("Copy code", async () => {
      try {
        await navigator.clipboard.writeText(input.value);
        copy.textContent = "Copied";
      } catch {
        input.select();
        copy.textContent = "Select and copy the code manually";
      }
    });
    copy.className = "primary";
    content.append(element("p", "Save this code now and share it privately. It will only appear once."),
      input, element("p", "Expires " + date.format(result.expiresAt)), copy);
  }

  function confirmChange(change: AdminChange, title: string, description: string, label: string) {
    const content = screen(title, () => load(), "Cancel");
    content.append(element("p", description));
    const form = document.createElement("form");
    form.method = "post";
    form.innerHTML = `
      <div>
        <label for="admin-password">Your administrator password</label>
        <input id="admin-password" type="password" autocomplete="current-password" required>
      </div>
      <p role="alert"></p>
      <button type="submit" class="primary"></button>`;
    content.append(form);
    const password = form.querySelector("input")!;
    const submit = form.querySelector("button")!;
    submit.textContent = label;
    password.focus();
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      const alert = form.querySelector("p")!;
      alert.textContent = "";
      const pending = request<AdminResult>("admin", { ...change, password: password.value });
      password.value = "";
      panel.querySelectorAll("button").forEach(control => control.disabled = true);
      // Losing the dialog during a write could discard a single-use code.
      const wait = (event: Event) => event.preventDefault();
      panel.addEventListener("cancel", wait);
      try {
        const result = await pending;
        if (!content.isConnected) return;
        if ("code" in result) {
          showCode(result, change.action === "recover" ? "Recovery for " + change.player : "Invitation #" + result.id);
        } else {
          await load(confirmation(change));
        }
      } catch (error) {
        alert.textContent = failure(error);
        password.focus();
      } finally {
        panel.removeEventListener("cancel", wait);
        if (content.isConnected) panel.querySelectorAll("button").forEach(control => control.disabled = false);
      }
    };
  }

  function playerRow(player: PlayerSummary) {
    const { username, status, sessions } = player;
    const row = document.createElement("details");
    const summary = element("summary", "");
    const state = element("span", status === "active"
      ? sessions.length + (sessions.length === 1 ? " session" : " sessions")
      : status === "suspended" ? "Suspended" : "Disabled");
    state.className = status;
    summary.append(element("strong", username), state);
    row.append(summary, element("p", player.lastLoginAt === null ? "No sign-ins yet" :
      "Last sign-in " + date.format(player.lastLoginAt)));
    row.open = expanded === username;
    row.ontoggle = () => {
      if (row.open) expanded = username;
      else if (expanded === username) expanded = "";
    };
    if (status === "disabled") return row;
    if (status === "suspended") {
      row.append(button("Restore access", () => confirmChange({ action: "restore", player: username },
        "Restore " + username + "?", "This player can sign in again. Old sessions and recovery codes stay invalid.", "Restore access")));
      return row;
    }
    for (const session of sessions) {
      const device = element("div", "");
      device.className = "admin-entry";
      const since = date.format(session.createdAt);
      const info = element("div", session.remembered ? "Remembered browser" : "Browser session");
      info.append(element("p", "Signed in " + since), element("p", "Last active " + date.format(session.lastSeenAt)));
      device.append(info, button("Sign out", () => confirmChange({
        action: "revoke-session", player: username, sessionId: session.id,
      }, "Sign out " + username + "?", "Disconnect only the session started " + since + ". Other sessions stay active.", "Sign out")));
      row.append(device);
    }
    const controls = element("div", "");
    controls.className = "admin-actions";
    if (sessions.length) controls.append(button("Sign out all", () => confirmChange({ action: "sign-out", player: username },
      "Sign out " + username + " everywhere?", "Disconnect every session. The player can sign back in immediately.", "Sign out all")));
    controls.append(button("Recovery code", () => confirmChange({ action: "recover", player: username },
      "Recovery for " + username, "Verify the player’s identity first. The new code replaces any previous code and expires in 15 minutes.", "Issue recovery code")));
    const suspend = button("Suspend", () => confirmChange({ action: "suspend", player: username },
      "Suspend " + username + "?", "Disconnect all sessions, invalidate recovery codes and block sign-in until you restore access. The game clock keeps running.", "Suspend player"));
    suspend.className = "suspend";
    controls.append(suspend);
    row.append(controls);
    return row;
  }

  async function load(notice = "") {
    const content = screen("Administration", back);
    const status = element("p", "Loading accounts…");
    status.setAttribute("role", "status");
    content.append(status);
    let data: AdminOverview;
    try {
      data = await request<AdminOverview>("admin");
    } catch (error) {
      status.textContent = failure(error);
      content.append(button("Try again", () => load()));
      return;
    }
    if (!content.isConnected) return;
    const menu = element("div", "");
    menu.className = "admin-menu";
    const body = element("div", "");
    const players = button("Players", () => render("players"));
    const invites = button("Invitations", () => render("invitations"));
    menu.append(players, invites, button("Refresh", () => load()));
    content.replaceChildren(menu, status, body);
    function render(next: typeof page) {
      page = next;
      players.setAttribute("aria-pressed", String(page === "players"));
      invites.setAttribute("aria-pressed", String(page === "invitations"));
      body.replaceChildren();
      status.textContent = "";
      if (page === "players") {
        const filter = document.createElement("input");
        filter.type = "search";
        filter.placeholder = "Find a player";
        filter.setAttribute("aria-label", filter.placeholder);
        filter.value = search;
        const list = element("div", "");
        const update = () => {
          search = filter.value;
          const matches = data.players.filter(p => p.username.toLowerCase().includes(search.trim().toLowerCase()));
          list.replaceChildren(...matches.map(playerRow));
          if (!matches.length) list.append(element("p", data.players.length ? "No matching players." : "No players yet. Create an invitation to get started."));
        };
        filter.oninput = update;
        body.append(filter, list);
        update();
      } else {
        const issue = button("Create invitation", () => confirmChange({ action: "invite" }, "Create invitation?",
          "A new player can use this code once within seven days. Registration must be open or invite-only.", "Create invitation"));
        issue.className = "primary";
        body.append(issue);
        for (const invite of data.invitations) {
          const row = element("div", "");
          row.className = "admin-entry";
          const info = element("div", "#" + invite.id + " · " + (invite.usedBy ? "Used by " + invite.usedBy : invite.status));
          info.append(element("p", "Issued by " + invite.creator));
          row.append(info);
          if (invite.status === "pending") {
            info.append(element("p", "Expires " + date.format(invite.expiresAt)));
            row.append(button("Revoke", () => confirmChange({ action: "revoke-invitation", invitationId: invite.id },
              "Revoke invitation #" + invite.id + "?", "This code will no longer accept registrations.", "Revoke invitation")));
          }
          body.append(row);
        }
      }
    }
    render(page);
    status.textContent = notice;
  }
  void load();
}
