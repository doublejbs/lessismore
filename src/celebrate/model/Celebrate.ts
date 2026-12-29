import { makeObservable, observable, action } from 'mobx';

// 사용자 문서는 본인만 읽을 수 있어 서버 함수(functions/userCount.js)가 센 개수만 받는다.
const USER_COUNT_URL = '/api/user-count';

class Celebrate {
  // null = 불러오지 못함. 실패했을 때 다른 숫자로 채우지 않는다.
  public userCount: number | null = null;
  public isLoading: boolean = true;

  constructor() {
    makeObservable(this, {
      userCount: observable,
      isLoading: observable,
      setUserCount: action,
      setIsLoading: action,
      fetchUserCount: action,
    });
  }

  public get getUserCount(): number | null {
    return this.userCount;
  }

  public get getIsLoading(): boolean {
    return this.isLoading;
  }

  public setUserCount(count: number | null): void {
    this.userCount = count;
  }

  public setIsLoading(loading: boolean): void {
    this.isLoading = loading;
  }

  public async fetchUserCount(): Promise<void> {
    if (this.userCount !== null) {
      return;
    }

    try {
      this.setIsLoading(true);
      this.setUserCount(await this.requestUserCount());
    } catch (error) {
      console.error('사용자 수를 가져오는 중 오류 발생:', error);
      this.setUserCount(null);
    } finally {
      this.setIsLoading(false);
    }
  }

  private async requestUserCount(): Promise<number> {
    const response = await fetch(USER_COUNT_URL);

    if (!response.ok) {
      throw new Error(`user count ${response.status}`);
    }

    const { count } = await response.json();

    if (typeof count !== 'number') {
      throw new Error('user count 응답 형식 오류');
    }

    return count;
  }
}

export default Celebrate;
