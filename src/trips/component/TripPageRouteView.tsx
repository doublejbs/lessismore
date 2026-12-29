import { FC } from 'react';

// 여행 둘러보기 공개 페이지(/trips/:id, /trips/gear/:id) 라우트. 본문은 서버(functions/tripPages.js)가 그린다.
// 라우트가 없으면 `*`가 /app-install로 보내 서버 본문이 사라진다 — 그것을 막는 자리다.
// 서버는 정상·없음(404)·읽기 오류 모두 본문을 그리고 `data-trip-state`(ok·not-found·error)로 종류를 표시한다.
// 서버 본문이 있으면 그 안내가 맞으므로 아무것도 그리지 않는다 — 오류가 "공유 해제" 안내로 바뀌지 않는다.
// 서버 본문이 없을 때(로컬 개발·클라이언트 내비게이션)는 상태를 알 수 없으므로 다시 시도를 안내한다.
const TripPageRouteView: FC = () => {
  const hasServerBody = document.getElementById('trip-page-static') !== null;

  if (hasServerBody) {
    return null;
  }

  return (
    <div style={styles.center}>
      <p style={styles.muted}>여행을 불러오지 못했어요</p>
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
    fontSize: 14,
    color: '#555555',
  },
};

export default TripPageRouteView;
