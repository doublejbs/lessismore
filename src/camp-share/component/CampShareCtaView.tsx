import { FC } from 'react';
import { openAppScheme } from '../../utils/AppSchemeLink';
import { logEvent } from '../../utils/Analytics';
import StoreCampaignType from '../../utils/StoreCampaignType';

interface Props {
  campSpotId: string;
}

// 박지 공유 랜딩의 '앱에서 보기' 버튼 + 안내 문구(CS-7).
// 서버 본문(#camp-spot-cta)에 포털로 그리거나 SPA 카드 안에 그린다.
const CampShareCtaView: FC<Props> = ({ campSpotId }) => {
  const handleClick = () => {
    logEvent('click_camp_share_open_app', { camp_spot_id: campSpotId });
    openAppScheme(`lessismoreapp://camp-site/${campSpotId}`, StoreCampaignType.CampShare);
  };

  return (
    <>
      <button type='button' style={styles.cta} onClick={handleClick}>
        앱에서 보기
      </button>
      <p style={styles.ctaHint}>useless 앱이 없으면 앱스토어로 이동해요</p>
    </>
  );
};

const styles: Record<string, React.CSSProperties> = {
  cta: {
    width: '100%',
    marginTop: 24,
    padding: '16px 0',
    border: 'none',
    borderRadius: 12,
    backgroundColor: '#000000',
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: 600,
    cursor: 'pointer',
  },
  ctaHint: {
    fontSize: 12,
    color: '#767676',
    textAlign: 'center',
    marginTop: 8,
  },
};

export default CampShareCtaView;
