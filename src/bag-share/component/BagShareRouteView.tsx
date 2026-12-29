import { FC } from 'react';

// 배낭 공유(/bag-share/:id) 라우트. 본문은 서버(functions/bagSharePages.js)가 앱 번들 없이 그린다.
// 라우트가 없으면 `*`가 /app-install로 보내므로 자리를 지킨다.
// 서버 본문이 없을 때(로컬 개발·클라이언트 내비게이션)만 다시 시도를 안내한다.
const BagShareRouteView: FC = () => {
  const hasServerBody = document.getElementById('bag-share-static') !== null;

  if (hasServerBody) {
    return null;
  }

  return (
    <div style={styles.center}>
      <p style={styles.muted}>배낭을 불러오지 못했어요</p>
      <a href={window.location.href} style={styles.linkMuted}>
        다시 시도
      </a>
      <a href='/' style={styles.linkMuted}>
        useless 홈으로
      </a>
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  center: {
    minHeight: '100vh',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    backgroundColor: '#FFFFFF',
  },
  muted: {
    fontSize: 15,
    color: '#767676',
  },
  linkMuted: {
    display: 'inline-flex',
    alignItems: 'center',
    minHeight: 44,
    fontSize: 14,
    color: '#555555',
  },
};

export default BagShareRouteView;
