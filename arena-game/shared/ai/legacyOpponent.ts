import weights from '../directPolicy.json';
import { bundledPolicy } from './learnedOpponent.ts';

/** The last version 4 release. Kept for the version 4 research tools and paired comparisons; the game does not load it. */
export const legacyOpponent = bundledPolicy(weights);
