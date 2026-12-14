import { describe, expect, it } from 'vitest';
import {
  classifyCollectionTypes, filterByCollectionType, parseCollectionTab, collectionTabStorageKey, collectionPageTitle,
} from '../../services/collectionType';

const mk = (id: string, mode: string, frequency: string, status = 'active') =>
  ({ id, investment: { calculation_mode: mode, frequency, status } });

const daily = mk('d', 'auto', 'daily');
const weekly = mk('w', 'manual', 'weekly');
const monthlyInst = mk('m', 'auto', 'monthly');
const interest = mk('j', 'interest_only', 'monthly');

describe('classifyCollectionTypes', () => {
  it('só parcelados: sem abas', () => {
    const i = classifyCollectionTypes([daily, weekly]);
    expect(i.showTabs).toBe(false);
    expect(i.installmentLabel).toBe('Diária e semanal');
  });
  it('só juros por mês: sem abas', () => {
    expect(classifyCollectionTypes([interest]).showTabs).toBe(false);
  });
  it('os dois tipos: abas, rótulo diária e semanal', () => {
    const i = classifyCollectionTypes([daily, weekly, interest]);
    expect(i.showTabs).toBe(true);
    expect(i.installmentLabel).toBe('Diária e semanal');
  });
  it('parcelado mensal junto: rótulo Parceladas', () => {
    expect(classifyCollectionTypes([daily, monthlyInst, interest]).installmentLabel).toBe('Parceladas');
  });
  it('contrato encerrado não conta para exibir abas', () => {
    expect(classifyCollectionTypes([daily, mk('x', 'interest_only', 'monthly', 'completed')]).showTabs).toBe(false);
  });
  it('parcelas pagas não contam para exibir abas', () => {
    const paidInterest = { ...mk('p', 'interest_only', 'monthly'), status: 'paid' };
    expect(classifyCollectionTypes([daily, paidInterest]).showTabs).toBe(false);
    const openInterest = { ...mk('o', 'interest_only', 'monthly'), status: 'pending' };
    expect(classifyCollectionTypes([daily, paidInterest, openInterest]).showTabs).toBe(true);
  });
  it('só pagas de um tipo + abertas do outro: sem abas', () => {
    const paidDaily = { ...daily, status: 'paid' };
    expect(classifyCollectionTypes([paidDaily, interest]).showTabs).toBe(false);
  });
  it('lista vazia', () => {
    expect(classifyCollectionTypes([]).showTabs).toBe(false);
  });
});

describe('filterByCollectionType', () => {
  const all = [daily, weekly, interest, monthlyInst];
  const info = classifyCollectionTypes(all);
  it('todos devolve tudo', () => expect(filterByCollectionType(all, 'all', info)).toHaveLength(4));
  it('parcelado exclui juros por mês', () =>
    expect(filterByCollectionType(all, 'installment', info).map(x => x.id)).toEqual(['d', 'w', 'm']));
  it('juros por mês só interest_only', () =>
    expect(filterByCollectionType(all, 'interest', info).map(x => x.id)).toEqual(['j']));
  it('sem os dois tipos ignora a aba salva', () => {
    const only = [daily, weekly];
    expect(filterByCollectionType(only, 'interest', classifyCollectionTypes(only))).toHaveLength(2);
  });
});

describe('persistência', () => {
  it('parse inválido cai em todos', () => {
    expect(parseCollectionTab('lixo')).toBe('all');
    expect(parseCollectionTab(null)).toBe('all');
    expect(parseCollectionTab('interest')).toBe('interest');
    expect(parseCollectionTab('installment')).toBe('installment');
  });
  it('chave é por tenant', () => {
    expect(collectionTabStorageKey('t1')).not.toBe(collectionTabStorageKey('t2'));
  });
});

describe('collectionPageTitle (BUL-002)', () => {
  it('com abas: Todos = Cobranças; Juros = Cobrança de juros; diária/semanal = Cobrança diária', () => {
    const info = classifyCollectionTypes([daily, interest]);
    expect(collectionPageTitle(info, 'all')).toBe('Cobranças');
    expect(collectionPageTitle(info, 'interest')).toBe('Cobrança de juros');
    expect(collectionPageTitle(info, 'installment')).toBe('Cobrança diária');
  });
  it('parceladas não diárias: Cobrança parcelada', () => {
    expect(collectionPageTitle(classifyCollectionTypes([monthlyInst, interest]), 'installment')).toBe('Cobrança parcelada');
  });
  it('sem abas: só parcelado mantém Cobrança diária; só juros vira Cobrança de juros', () => {
    expect(collectionPageTitle(classifyCollectionTypes([daily]), 'all')).toBe('Cobrança diária');
    expect(collectionPageTitle(classifyCollectionTypes([]), 'all')).toBe('Cobrança diária');
    expect(collectionPageTitle(classifyCollectionTypes([interest]), 'all')).toBe('Cobrança de juros');
  });
});
