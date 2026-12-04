// GA4(gtag) 이벤트 헬퍼. index.html 의 gtag 스니펫이 없으면(로컬 등) 아무것도 하지 않는다.
declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
  }
}

export const logEvent = (name: string, params?: Record<string, string>) => {
  if (typeof window === 'undefined' || typeof window.gtag !== 'function') {
    return;
  }

  window.gtag('event', name, params ?? {});
};
