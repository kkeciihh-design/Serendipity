export default function TripDetailLoading() {
  return (
    <main data-review-loading role="status" aria-label="正在打开旅行…" className="min-h-dvh bg-canvas py-8 sm:py-12">
      <div className="page-container">
        <h1 className="text-title text-ink">正在打开旅行…</h1>
        <div aria-hidden="true" className="mt-6 space-y-6 motion-safe:animate-pulse">
          <div className="rounded-2xl border border-line-hairline bg-surface p-6 sm:p-8">
            <div className="h-5 w-28 rounded-full bg-sunken" />
            <div className="mt-6 h-10 w-3/4 max-w-lg rounded-lg bg-sunken" />
            <div className="mt-4 h-4 w-2/3 max-w-md rounded-full bg-sunken" />
            <div className="mt-6 flex gap-3">{[0, 1, 2].map((item) => <div key={item} className="h-7 w-20 rounded-full bg-sunken" />)}</div>
          </div>
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_var(--w-aside)]">
            <div className="rounded-xl border border-line-hairline bg-surface p-6">
              <div className="mb-8 h-10 rounded-full bg-sunken" />
              {[0, 1, 2].map((item) => <div key={item} className="mt-5 flex gap-4"><div className="size-10 shrink-0 rounded-full bg-sunken" /><div className="flex-1 space-y-3"><div className="h-5 w-2/3 rounded-full bg-sunken" /><div className="h-16 rounded-lg bg-sunken" /></div></div>)}
            </div>
            <div className="rounded-xl border border-line-hairline bg-surface p-6"><div className="h-5 w-28 rounded-full bg-sunken" /><div className="mt-5 aspect-square rounded-lg bg-sunken" /></div>
          </div>
        </div>
      </div>
    </main>
  );
}
