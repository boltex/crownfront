// The directory contains no login secrets or permanent account identifiers.
export type PlayerSummary = {
  username: string;
  status: "active" | "suspended" | "disabled";
  lastLoginAt: number | null;
  sessions: { id: string; lastSeenAt: number; createdAt: number; remembered: boolean }[];
};

export type InvitationSummary = {
  id: number;
  creator: string;
  expiresAt: number;
  usedBy: string | null;
  status: "pending" | "used" | "revoked" | "expired";
};

export type AdminOverview = { players: PlayerSummary[]; invitations: InvitationSummary[] };
export type AdminChange =
  | { action: "suspend" | "restore" | "sign-out" | "recover"; player: string }
  | { action: "revoke-session"; player: string; sessionId: string }
  | { action: "invite" }
  | { action: "revoke-invitation"; invitationId: number };

export type AdminResult = { code: string; expiresAt: number; id?: number } | { done: true };
