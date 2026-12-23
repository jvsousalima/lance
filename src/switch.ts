import { language, speak, t, type Language } from '../shared/language.js';

const KEY = 'language';
const buttons = [...document.querySelectorAll<HTMLButtonElement>('.language button')];

function saved(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null; // The browser can refuse to keep anything.
  }
}

/** The texts of the page: English is in the HTML and Portuguese is beside it, in `data-pt`. */
function paint(): void {
  document.documentElement.lang = t('en', 'pt-BR');
  for (const element of document.querySelectorAll<HTMLElement>('[data-pt]')) {
    element.dataset.en ??= element.innerHTML;
    element.innerHTML = t(element.dataset.en, element.dataset.pt!);
  }
  for (const element of document.querySelectorAll<HTMLElement>('[data-pt-label]')) {
    element.dataset.enLabel ??= element.getAttribute('aria-label')!;
    element.setAttribute('aria-label', t(element.dataset.enLabel, element.dataset.ptLabel!));
  }
  for (const button of buttons) button.setAttribute('aria-pressed', String(button.value === language()));
}

const listeners: (() => void)[] = [];
/** `then` draws again what the script wrote. */
export const onLanguage = (then: () => void): void => void listeners.push(then);

function change(to: Language): void {
  if (to === language()) return;
  speak(to);
  try {
    localStorage.setItem(KEY, to);
  } catch {
    // It still works until the page is closed.
  }
  // The address says the language too, so a link opens in the one it was copied in.
  const url = new URL(location.href);
  url.searchParams.delete('lang');
  if (to === 'pt') url.searchParams.set('lang', 'pt');
  history.replaceState(history.state, '', url);
  paint();
  for (const then of listeners) then();
}

for (const button of buttons) button.addEventListener('click', () => change(button.value as Language));
speak((new URLSearchParams(location.search).get('lang') ?? saved()) === 'pt' ? 'pt' : 'en');
paint();
