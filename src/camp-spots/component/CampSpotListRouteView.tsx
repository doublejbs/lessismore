import { FC } from 'react';

// 박지 목록(/camp-spots, /camp-spots/:region) 라우트. 본문은 서버(campSpotPages)가 그린다.
// 서버 본문이 있으면 아무것도 그리지 않고, 없으면(로컬 개발 등) 안내만 보여준다.
const CampSpotListRouteView: FC = () => {
  const hasServerBody = document.getElementById('camp-spot-static') !== null;

  if (hasServerBody) {
    return null;
  }

  return (
    <div style={styles.center}>
      <p style={styles.muted}>박지 목록을 불러올 수 없어요</p>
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
    backgroundColor: '#F5F5F5',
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

export default CampSpotListRouteView;
