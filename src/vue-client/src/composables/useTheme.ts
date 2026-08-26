import { ref } from 'vue';

const DARK_KEY = 'ipm-theme-dark';

const isDark = ref(localStorage.getItem(DARK_KEY) === '1');

function apply() {
  document.documentElement.classList.toggle('theme-dark', isDark.value);
}

apply();

export function useTheme() {
  function toggleTheme() {
    isDark.value = !isDark.value;
    localStorage.setItem(DARK_KEY, isDark.value ? '1' : '0');
    apply();
  }
  return { isDark, toggleTheme };
}
