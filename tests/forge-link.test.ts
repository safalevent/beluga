import { describe, expect, it } from 'vitest';
import { linkFromPush, mergeRequestPage, webOfRemote } from '../src/workspaces/forge-link.js';

describe('forge links (a merge request on a host that isn’t GitHub)', () => {
  it('origin as a web page: https, ssh and scp addresses; a path on disk is none', () => {
    expect(webOfRemote('https://cnb.cool/sourceview/shopdaily.git')).toBe('https://cnb.cool/sourceview/shopdaily');
    expect(webOfRemote('git@gitlab.example.com:team/sub/app.git')).toBe('https://gitlab.example.com/team/sub/app');
    expect(webOfRemote('ssh://git@gitee.com:22/me/app')).toBe('https://gitee.com/me/app');
    expect(webOfRemote('/Users/me/repos/app.git')).toBeUndefined();
  });

  it('the link the host printed while pushing comes first', () => {
    expect(linkFromPush('remote:\nremote: To create a merge request for plan/x, visit:\nremote:   https://gitlab.com/me/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=plan%2Fx\nremote:\nTo gitlab.com:me/app.git')).toBe(
      'https://gitlab.com/me/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=plan%2Fx',
    );
    expect(linkFromPush('To https://cnb.cool/a/b.git\n * [new branch] plan/x -> plan/x')).toBeUndefined();
  });

  it('a well-known host’s new merge request page, else the repository’s page', () => {
    expect(mergeRequestPage('git@gitlab.com:me/app.git', 'plan/x', 'main')).toBe('https://gitlab.com/me/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=plan%2Fx&merge_request%5Btarget_branch%5D=main');
    expect(mergeRequestPage('https://gitee.com/me/app.git', 'plan/x', 'main')).toBe('https://gitee.com/me/app/compare/main...plan%2Fx');
    expect(mergeRequestPage('https://cnb.cool/sourceview/shopdaily.git', 'plan/x', 'main')).toBe('https://cnb.cool/sourceview/shopdaily');
  });
});
