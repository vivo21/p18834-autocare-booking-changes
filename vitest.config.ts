import { defineConfig } from "vitest/config";

// 判分器配置：五个测试文件共用同一个数据库与同一个被测服务，必须串行。
// esbuild 用自动 JSX 运行时：Next 工程里的组件按 tsconfig 的 preserve 不显式 import React，
// jsdom 渲染这类组件时不能要求它们补 import。
export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    include: ["verifier/*.test.ts"],
    globalSetup: ["verifier/global-setup.mts"],
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 240000
  }
});
