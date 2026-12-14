// services/autoUpdate.ts
//
// Atualização automática do app no aparelho do cobrador — sem pedir nada a ele,
// sem "limpar cache". Compara a versão QUE ESTÁ RODANDO (__APP_VERSION__, embutida
// no bundle em build) com a versão NO SERVIDOR (/version.json, servido sem cache).
// No boot (nada em andamento) recarrega sozinho; com o app já em uso NUNCA
// recarrega sozinho — publica "há versão nova" e a faixa UpdateBanner oferece o
// botão "Atualizar" (o usuário pode estar no meio de uma baixa).
//
// Por que isto importa: uma correção já publicada não resolve nada enquanto o
// aparelho continua abrindo o bundle antigo em cache. Foi o gargalo real — o fix
// existia em produção e o cliente seguia vendo o bug.

declare const __APP_VERSION__: string;

const TARGET_KEY = 'ef_autoupdate_target';
const POLL_MS = 5 * 60 * 1000; // relê /version.json a cada 5 min
const MIN_GAP_MS = 30 * 1000; // foco/visibilidade não repetem a checagem em menos de 30 s

export const UPDATE_EVENT = 'ef:update-available';
let availableVersion: string | null = null;
let applyFn: (() => void) | null = null;

/** Versão nova detectada e ainda não aplicada (null = app em dia). */
export function getAvailableUpdate(): string | null {
  return availableVersion;
}

/** Recarrega para a versão nova (chamado pelo botão "Atualizar"). */
export function applyUpdate(): void {
  if (applyFn) applyFn();
  else window.location.reload();
}

/** Throttle puro: já passou tempo suficiente desde a última checagem? */
export function isCheckDue(lastCheckAt: number, now: number, minGapMs: number = MIN_GAP_MS): boolean {
  return now - lastCheckAt >= minGapMs;
}

/**
 * Decisão pura (testável): deve recarregar para pegar a versão do servidor?
 * - Nunca em `dev` (build local sem commit).
 * - Só quando a versão do servidor difere da que está rodando.
 * - Nunca duas vezes para a MESMA versão-alvo — guarda anti-loop: se um reload não
 *   trouxe a versão nova (ex.: service worker ainda servindo o bundle antigo), não
 *   fica recarregando em loop.
 */
export function shouldReload(
  running: string,
  server: string | null | undefined,
  alreadyReloadedTo: string | null,
): boolean {
  if (!server) return false;
  if (running === 'dev' || server === 'dev') return false;
  if (server === running) return false;
  if (server === alreadyReloadedTo) return false;
  return true;
}

async function fetchServerVersion(): Promise<string | null> {
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data?.version === 'string' ? data.version : null;
  } catch {
    // Sem rede / offline: não é erro — segue com o que está no aparelho.
    return null;
  }
}

export function startAutoUpdate(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const running = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';
  if (running === 'dev') return; // só em produção/preview com versão de build

  let lastCheckAt = 0;
  // Se o usuário já interagiu antes do fetch terminar, o boot deixa de ser
  // "seguro" para recarregar sozinho: vira faixa.
  let interacted = false;
  const markInteracted = (): void => { interacted = true; };
  window.addEventListener('pointerdown', markInteracted, { capture: true, once: true });
  window.addEventListener('keydown', markInteracted, { capture: true, once: true });
  let reloading = false;

  const readTarget = (): string | null => {
    try { return sessionStorage.getItem(TARGET_KEY); } catch { return null; }
  };
  const doReload = (version: string): void => {
    if (reloading) return;
    reloading = true;
    // Marca ANTES de recarregar: se o reload não trouxer a versão nova, o guard
    // impede um novo reload para a mesma versão (anti-loop).
    try { sessionStorage.setItem(TARGET_KEY, version); } catch { /* modo privado */ }
    window.location.reload();
  };

  const check = async (reloadIfVisible: boolean): Promise<void> => {
    lastCheckAt = Date.now();
    const server = await fetchServerVersion();
    if (!server || !shouldReload(running, server, readTarget())) return;
    // reloadIfVisible: no cold boot nada está em andamento → pode recarregar já
    // (corrige o aparelho que abriu com cache antigo). Depois disso, só avisa.
    if (reloadIfVisible && !interacted) {
      doReload(server);
      return;
    }
    if (availableVersion === server) return;
    availableVersion = server;
    applyFn = () => doReload(server);
    window.dispatchEvent(new Event(UPDATE_EVENT));
  };

  const checkIfDue = (): void => {
    if (document.visibilityState === 'visible' && isCheckDue(lastCheckAt, Date.now())) void check(false);
  };

  // Voltou ao app (ou ganhou foco): confere se saiu versão nova enquanto esteve fora.
  document.addEventListener('visibilitychange', checkIfDue);
  window.addEventListener('focus', checkIfDue);

  // Boot: aparelho pode ter aberto com bundle antigo em cache → recarrega já.
  void check(true);
  // Enquanto o app fica aberto o dia todo em campo, confere periodicamente.
  window.setInterval(() => void check(false), POLL_MS);
}
