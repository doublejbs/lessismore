import { FC, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { observer } from 'mobx-react-lite';
import CampShare from '../model/CampShare';
import CampShareView from './CampShareView';

const SERVER_BODY_ELEMENT_ID = 'camp-spot-static';

// 박지 공유 랜딩(CS-7) 진입. /camp-share/:id 에서 박지를 로드해 표시한다.
// 서버 본문(campSpotPages)이 있으면 박지를 다시 읽지 않는다 — 포털 CTA는 id만 쓴다.
const CampShareWrapper: FC = () => {
  const { id } = useParams();
  const [campShare] = useState(() => CampShare.from(id ?? ''));

  useEffect(() => {
    const hasServerBody = document.getElementById(SERVER_BODY_ELEMENT_ID) !== null;

    if (hasServerBody) {
      return;
    }

    void campShare.initialize();
  }, [campShare]);

  return <CampShareView campShare={campShare} />;
};

export default observer(CampShareWrapper);
