import type { WhatsNewRelease } from './changelog';

export const WHATSNEW_KEY_PREFIX = 'EF_WHATSNEW_SEEN_';

export interface WhatsNewDecision {
  /** Releases a exibir, mais nova primeiro (vazio = não abrir). */
  show: WhatsNewRelease[];
  /** Se não for null, gravar este id como "visto" imediatamente (sem abrir). */
  markSeenId: string | null;
}

const sortNewestFirst = (releases: WhatsNewRelease[]) =>
  [...releases].sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

/**
 * Decide quais novidades mostrar.
 * - Já tem "visto": mostra só as releases mais novas que ele.
 * - Sem "visto" (primeiro acesso a este recurso): conta criada na data da última release ou depois
 *   é usuário novo, então marca como visto sem abrir; conta antiga (ou data desconhecida) vê só a última release.
 */
export const decideWhatsNew = (
  releases: WhatsNewRelease[],
  seenId: string | null,
  profileCreatedAt?: string | null,
): WhatsNewDecision => {
  const sorted = sortNewestFirst(releases);
  if (sorted.length === 0) return { show: [], markSeenId: null };
  const latest = sorted[0];

  if (seenId) {
    return { show: sorted.filter(r => r.id > seenId), markSeenId: null };
  }

  const created = typeof profileCreatedAt === 'string' ? profileCreatedAt.slice(0, 10) : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(created) && created >= latest.id) {
    return { show: [], markSeenId: latest.id };
  }
  return { show: [latest], markSeenId: null };
};

export const readSeen = (profileId: string): string | null => {
  try { return localStorage.getItem(WHATSNEW_KEY_PREFIX + profileId); } catch { return null; }
};

export const writeSeen = (profileId: string, releaseId: string) => {
  try { localStorage.setItem(WHATSNEW_KEY_PREFIX + profileId, releaseId); } catch { /* storage indisponível */ }
};
