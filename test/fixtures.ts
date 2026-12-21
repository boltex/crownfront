import { RECRUITS, type Follower } from "../shared/board.js";

// Pick a specific offer in a scripted AI deployment even as the shop grows.
export const recruitDraw = (role: Follower) => (RECRUITS.indexOf(role) + .5) / RECRUITS.length;
