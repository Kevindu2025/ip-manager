export interface BlockResult {
  blocked: boolean;
  reason?: string;
  matchedRule?: string;
}

const DANGEROUS_PATTERNS: { regex: RegExp; rule: string }[] = [
  { regex: /rm\s+[-]?[rf]*\s+\//, rule: '删除根目录' },
  { regex: /mkfs\.\w+/, rule: '格式化磁盘' },
  { regex: /dd\s+if=.*of=\/dev\//, rule: '覆写块设备' },
  { regex: /chmod\s+.*777\s+\//, rule: '权限破坏' },
  { regex: /^(reboot|shutdown|poweroff|halt|init\s+[06])\b/, rule: '系统关机/重启' },
  { regex: /^(userdel|groupdel|passwd)\b/, rule: '用户管理操作' },
  { regex: /:\(\)\s*\{/, rule: 'Fork 炸弹' },
  { regex: />\s*\/dev\/(sda|mem|kmem|port)\b/, rule: '危险写内存/磁盘' },
  { regex: /iptables\s+.*-F\b/, rule: '防火墙规则清空' },
  { regex: /curl.*\|\s*(bash|sh)\b/, rule: '远程下载执行' },
  { regex: /wget.*-O.*\|\s*(bash|sh)\b/, rule: '远程下载执行' },
  { regex: /mv\s+\/\s+\/dev\/null/, rule: '破坏根目录' },
];

export function checkDangerousCommand(command: string): BlockResult {
  for (const { regex, rule } of DANGEROUS_PATTERNS) {
    if (regex.test(command.trim())) {
      return {
        blocked: true,
        reason: `命令已被系统安全策略拦截（匹配规则: ${rule}）`,
        matchedRule: rule,
      };
    }
  }
  return { blocked: false };
}
