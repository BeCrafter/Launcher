// 卡片墙上的删除。和旁边的图钉同一套 24 画板、同一描边，外框宽高和垂直中线对齐。

export function StickyTrashIcon(): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8.17 5.87V4.33c0-.77.79-1.33 1.73-1.33h4.23c.92 0 1.72.55 1.72 1.33v1.54" />
      <path d="M3 5.87h18" />
      <path d="M5.52 5.87v13.36c0 .99.92 1.77 2.12 1.77h8.72c1.2 0 2.12-.77 2.12-1.77V5.87" />
      <path d="M9.62 9.52v7.29M14.38 9.52v7.29" />
    </svg>
  )
}
