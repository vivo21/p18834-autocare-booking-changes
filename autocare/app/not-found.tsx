import Link from "next/link";

export default function NotFound() {
  return (
    <section className="card">
      <h1>页面不存在</h1>
      <p>
        请返回 <Link href="/">首页</Link> 重新选择。
      </p>
    </section>
  );
}
