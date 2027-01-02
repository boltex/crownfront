import type { Follower } from "./board.js";

// Public ranked records use the names already shown in the lobby.
export type RankedPlayer = {
  name: string;
  rank: number | null;
  rating: number;
  peak: number;
  played: number;
  wins: number;
  losses: number;
  draws: number;
};

export type Leaderboard = {
  players: RankedPlayer[];
  total: number;
  page: number;
  pages: number;
  qualifyingWars: number;
  me: RankedPlayer;
};

export type PlayerProfile = {
  player: RankedPlayer;
  qualifyingWars: number;
  longestWar: number;
  greatestAdvance: number;
  personal?: {
    favourite: Follower | null;
    recruited: number;
    kingsRevived: number;
    coinsStolen: number;
    possessions: number;
  };
};
