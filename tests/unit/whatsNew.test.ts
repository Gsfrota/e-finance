import { describe, it, expect } from 'vitest';
import { decideWhatsNew } from '../../components/whatsnew/whatsNewLogic';
import type { WhatsNewRelease } from '../../components/whatsnew/changelog';

const mk = (id: string): WhatsNewRelease => ({ id, date: id, title: id, items: [] });
const R = [mk('2026-11-01'), mk('2026-12-09'), mk('2026-10-01')];

describe('decideWhatsNew', () => {
  it('lista vazia: nada', () => {
    expect(decideWhatsNew([], null, null)).toEqual({ show: [], markSeenId: null });
  });
  it('já viu a última: nada', () => {
    expect(decideWhatsNew(R, '2026-12-09', '2020-01-01')).toEqual({ show: [], markSeenId: null });
  });
  it('viu uma antiga: mostra só as mais novas, mais nova primeiro', () => {
    expect(decideWhatsNew(R, '2026-10-01', null).show.map(r => r.id)).toEqual(['2026-12-09', '2026-11-01']);
  });
  it('sem chave e conta antiga: só a última release', () => {
    const d = decideWhatsNew(R, null, '2026-05-01T10:00:00Z');
    expect(d.show.map(r => r.id)).toEqual(['2026-12-09']);
    expect(d.markSeenId).toBeNull();
  });
  it('sem chave e conta criada depois da release: marca visto sem abrir', () => {
    expect(decideWhatsNew(R, null, '2026-12-10T00:00:00Z')).toEqual({ show: [], markSeenId: '2026-12-09' });
  });
  it('sem chave e sem created_at: só a última', () => {
    expect(decideWhatsNew(R, null, undefined).show.map(r => r.id)).toEqual(['2026-12-09']);
  });
});
