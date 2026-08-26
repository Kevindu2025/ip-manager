import { createApp } from 'vue';
import App from './App.vue';
import router from './router';
import './styles/theme.css';
import './styles/animations.css';
import './styles/fluent.css';
import './styles/app.css';

const app = createApp(App);

// 全局注册 WinUIonWeb 的所有 .vue 控件, 这样模板里可直接使用 <WinButton> 等
const modules = import.meta.glob('./components/**/*.vue', { eager: true });
for (const filePath in modules) {
  const name = filePath.split('/').pop()!.replace(/\.vue$/, '');
  // @ts-expect-error 动态组件
  app.component(name, modules[filePath].default);
}

app.use(router);
app.mount('#app');
