// 仅响应用户在面板发起的本次核验。只返回状态，不传输聊天内容。
(() => {
  const compact = text => String(text || '').replace(/\s+/g, '');
  const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';

  function inspect({ company, title, greetingText }) {
    if (!company || !title || !greetingText || location.pathname !== '/web/geek/chat') return null;
    const lists = [...document.querySelectorAll('.im-list')].filter(visible);
    if (lists.length !== 1) return null;
    const list = lists[0];
    const bounds = list.getBoundingClientRect();
    // 只匹配消息栏上方的会话头部，排除左侧联系人列表、聊天正文和隐藏节点。
    function inHeader(node) {
      const r = node.getBoundingClientRect();
      return visible(node) && r.left >= bounds.left && r.right <= bounds.right + 2 &&
        r.top > bounds.top - 170 && r.top < bounds.top + 45 && !node.closest('.im-list');
    }
    const exact = (node, value) => compact(node.innerText) === compact(value);
    const titleNode = [...document.querySelectorAll('.left-content, .left-content *')]
      .find(node => inHeader(node) && exact(node, title));
    if (!titleNode) return null;
    const companyNode = [...document.querySelectorAll('span, a, div, strong, h3')]
      .find(node => inHeader(node) && exact(node, company) &&
        node.getBoundingClientRect().bottom <= titleNode.getBoundingClientRect().top + 2);
    if (!companyNode) return null;
    const own = [...list.querySelectorAll('.message-item.item-myself')].filter(visible);
    const match = own.find(row => [...row.querySelectorAll('.text-content')].some(el => exact(el, greetingText)));
    const feedback = compact(match?.querySelector('.message-status')?.innerText);
    const receipt = ['送达', '已送达', '已读'].includes(feedback) ? feedback : '';
    const resume = [...document.querySelectorAll('.toolbar-btn')].find(node => {
      const r = node.getBoundingClientRect();
      return visible(node) && r.left >= bounds.left && r.right <= bounds.right &&
        r.top >= bounds.bottom - 5 && exact(node, '发简历');
    });
    const blocked = Boolean(resume?.matches('.unable, [aria-disabled="true"]'));
    return { match: Boolean(match), receipt, blocked, available: Boolean(resume) && !blocked };
  }

  chrome.runtime.onMessage.addListener((request, sender, respond) => {
    if (request.type !== 'CHECK_CHAT' || sender.id !== chrome.runtime.id) return;
    const result = inspect(request);
    if (result) respond(result);
  });
})();
