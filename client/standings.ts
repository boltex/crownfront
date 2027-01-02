import type { Leaderboard, PlayerProfile, RankedPlayer } from "../shared/standings.js";

type Request = <T>(path: string) => Promise<T>;

function node<K extends keyof HTMLElementTagNameMap>(tag: K, value: string | number, style = "") {
  const el = document.createElement(tag);
  el.textContent = String(value);
  if (style) el.className = style;
  return el;
}

function control(label: string, click: () => void, style = "") {
  const button = node("button", label, style);
  button.onclick = click;
  return button;
}

function placement(p: RankedPlayer, minimum: number) {
  return p.rank ? "Rank #" + p.rank : "Provisional · " + p.played + " / " + minimum + " wars";
}

function quantity(n: number, unit: string) {
  return n + " " + unit + (n === 1 ? "" : "s");
}

// Reuse the account dialog. Each navigation creates a new body so a late
// response can never replace another page or reopen a dismissed dialog.
export function standings(panel: HTMLDialogElement, request: Request, account?: () => void) {
  function screen(title: string, back?: () => void) {
    panel.innerHTML = `
      <button class="account-close" aria-label="Close standings">×</button>
      <div class="ornament">Ranked wars</div>
      <h1 id="panel-title" tabindex="-1"></h1>
      <section class="standings"><p role="status">Loading…</p></section>
      <div class="account-foot"></div>`;
    const heading = panel.querySelector("h1")!;
    heading.textContent = title;
    const footer = panel.querySelector<HTMLElement>(".account-foot")!;
    if (back) footer.append(control("Back to leaderboard", back));
    if (account) footer.append(control("Back to account", account));
    panel.querySelector<HTMLButtonElement>(".account-close")!.onclick = () => panel.close();
    if (!panel.open) panel.showModal();
    panel.scrollTop = 0;
    heading.focus();
    return panel.querySelector<HTMLElement>(".standings")!;
  }

  async function load<T>(body: HTMLElement, path: string, render: (data: T) => void) {
    try {
      const data = await request<T>(path);
      if (!body.isConnected || !panel.open) return;
      body.replaceChildren();
      render(data);
    } catch (error) {
      const alert = node("p", error instanceof Error && !(error instanceof TypeError)
        ? error.message : "Unable to reach Crownfront.");
      alert.setAttribute("role", "alert");
      body.replaceChildren(alert, control("Try again", () => load(body, path, render)));
    }
  }

  function board(page = 1) {
    const body = screen("Leaderboard");
    void load<Leaderboard>(body, "leaderboard?page=" + page, data => {
      const { me, players, qualifyingWars, total } = data;
      const own = control("", () => profile(data.page), "my-standing");
      own.append(node("strong", "My profile"), node("span", placement(me, qualifyingWars)),
        node("strong", me.rating + " Elo ›"));
      body.append(own);
      if (!total) {
        body.append(node("p", "No ranked wars yet. Finish a ranked war to appear here.", "ladder-note"));
        return;
      }
      const table = node("table", "");
      table.setAttribute("aria-label", "Ranked players");
      table.innerHTML = `<thead><tr><th>Rank</th><th>Player</th><th>Elo</th>
        <th>Wars</th><th><abbr title="Wins · Losses · Draws">W · L · D</abbr></th></tr></thead>`;
      const list = table.createTBody();
      let provisional = false;
      for (const p of players) {
        if (!provisional && p.rank === null) {
          const label = list.insertRow().insertCell();
          label.colSpan = 5;
          label.className = "provisional";
          label.textContent = "Provisional · Ranked after " + qualifyingWars + " wars";
          provisional = true;
        }
        const row = list.insertRow();
        if (p.name === me.name) row.className = "own-standing";
        row.insertCell().textContent = p.rank === null ? "–" : String(p.rank);
        const link = control(p.name, () => profile(data.page, p.name));
        link.setAttribute("aria-label", "View profile for " + p.name);
        row.insertCell().append(link);
        row.insertCell().textContent = String(p.rating);
        row.insertCell().textContent = String(p.played);
        row.insertCell().textContent = [p.wins, p.losses, p.draws].join(" · ");
      }
      const scroll = node("div", "", "ladder-list");
      scroll.append(table);
      body.append(scroll);
      const pages = node("div", "", "ladder-pages");
      const prev = control("‹ Previous", () => board(data.page - 1));
      const next = control("Next ›", () => board(data.page + 1));
      prev.disabled = data.page === 1;
      next.disabled = data.page === data.pages;
      if (data.pages > 1) pages.append(prev, node("span", data.page + " / " + data.pages), next);
      else pages.append(node("span", quantity(total, "player")));
      pages.append(control("Refresh", () => board(data.page)));
      body.append(pages);
    });
  }

  function profile(page?: number, name?: string) {
    const body = screen(name ?? "My profile", page ? () => board(page) : undefined);
    if (!page) panel.querySelector(".account-foot")!.prepend(control("Leaderboard", () => board()));
    void load<PlayerProfile>(body, name ? "profile?player=" + encodeURIComponent(name) : "profile", data => {
      const { player: p, qualifyingWars, personal } = data;
      panel.querySelector("h1")!.textContent = p.name;
      const crest = node("div", "", "profile-crest");
      crest.innerHTML = '<svg aria-hidden="true"><use href="/icons.svg#king"/></svg>';
      crest.append(node("strong", p.rating + " Elo"), node("span", placement(p, qualifyingWars)));
      body.append(crest);
      if (!p.played) {
        body.append(node("p", "Play your first ranked war to start your record. Practice and casual wars don’t count.", "ladder-note"));
        return;
      }
      const record = node("div", "", "profile-record");
      for (const [label, value] of [["Wars", p.played], ["Wins", p.wins], ["Losses", p.losses], ["Draws", p.draws]] as const) {
        const cell = node("div", "");
        cell.append(node("strong", value), node("small", label));
        record.append(cell);
      }
      body.append(record);
      const stats = node("dl", "", "profile-stats");
      const stat = (label: string, value: string | number) => stats.append(node("dt", label), node("dd", value));
      stat("Peak Elo", p.peak);
      stat("Win rate", Math.round(1000 * p.wins / p.played) / 10 + "%");
      stat("Longest war", quantity(data.longestWar, "turn"));
      stat("Greatest advance", quantity(data.greatestAdvance, "column"));
      if (personal) {
        stats.append(node("dt", "Only visible to you", "private-record"));
        const unit = personal.favourite;
        stat("Favourite unit", unit ? unit[0]!.toUpperCase() + unit.slice(1) + " × " + personal.recruited : "None yet");
        if (unit) {
          const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          icon.setAttribute("aria-hidden", "true");
          const symbol = document.createElementNS(icon.namespaceURI, "use");
          symbol.setAttribute("href", "/icons.svg#" + unit);
          icon.append(symbol);
          stats.lastElementChild!.prepend(icon);
        }
        stat("Kings revived", personal.kingsRevived);
        stat("Coins stolen", personal.coinsStolen);
        stat("Possessions", personal.possessions);
      }
      body.append(stats);
    });
  }

  if (account) profile();
  else board();
}
