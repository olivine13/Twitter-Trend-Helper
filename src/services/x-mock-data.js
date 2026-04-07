function createTweet(id, author, type, text, hoursAgo, stats, authorMeta) {
  const tweetUrl = `https://twitter.com/${author}/status/${id}`;
  return {
    id: String(id),
    author,
    authorDisplayName: authorMeta?.displayName || author,
    authorAvatarUrl: authorMeta?.avatarUrl || `https://unavatar.io/twitter/${author}`,
    authorProfileUrl: authorMeta?.profileUrl || `https://twitter.com/${author}`,
    authorBio: authorMeta?.bio || '',
    type,
    text,
    quotedText: '',
    url: tweetUrl,
    publishedAt: new Date(Date.now() - hoursAgo * 60 * 60 * 1000).toISOString(),
    stats: {
      likes: stats.likes || 0,
      retweets: stats.retweets || 0,
      replies: stats.replies || 0,
      quotes: stats.quotes || 0
    },
    source: {
      platform: 'X',
      author: `@${author}`,
      authorDisplayName: authorMeta?.displayName || author,
      url: tweetUrl
    },
    rawTitle: ''
  };
}

const MOCK_KOL_META = {
  sama: {
    displayName: 'Sam Altman',
    avatarUrl: 'https://unavatar.io/twitter/sama',
    profileUrl: 'https://twitter.com/sama',
    bio: 'OpenAI CEO'
  },
  elonmusk: {
    displayName: 'Elon Musk',
    avatarUrl: 'https://unavatar.io/twitter/elonmusk',
    profileUrl: 'https://twitter.com/elonmusk',
    bio: 'xAI / Tesla / SpaceX CEO'
  },
  ylecun: {
    displayName: 'Yann LeCun',
    avatarUrl: 'https://unavatar.io/twitter/ylecun',
    profileUrl: 'https://twitter.com/ylecun',
    bio: 'Meta Chief AI Scientist'
  },
  AndrewYNg: {
    displayName: 'Andrew Ng',
    avatarUrl: 'https://unavatar.io/twitter/AndrewYNg',
    profileUrl: 'https://twitter.com/AndrewYNg',
    bio: 'AI Fund / DeepLearning.AI'
  },
  demishassabis: {
    displayName: 'Demis Hassabis',
    avatarUrl: 'https://unavatar.io/twitter/demishassabis',
    profileUrl: 'https://twitter.com/demishassabis',
    bio: 'Google DeepMind CEO'
  },
  karpathy: {
    displayName: 'Andrej Karpathy',
    avatarUrl: 'https://unavatar.io/twitter/karpathy',
    profileUrl: 'https://twitter.com/karpathy',
    bio: 'AI educator, former OpenAI/Tesla'
  },
  GaryMarcus: {
    displayName: 'Gary Marcus',
    avatarUrl: 'https://unavatar.io/twitter/GaryMarcus',
    profileUrl: 'https://twitter.com/GaryMarcus',
    bio: 'AI critic and researcher'
  },
  emollick: {
    displayName: 'Ethan Mollick',
    avatarUrl: 'https://unavatar.io/twitter/emollick',
    profileUrl: 'https://twitter.com/emollick',
    bio: 'Wharton professor'
  },
  benedictevans: {
    displayName: 'Benedict Evans',
    avatarUrl: 'https://unavatar.io/twitter/benedictevans',
    profileUrl: 'https://twitter.com/benedictevans',
    bio: 'Tech analyst'
  },
  fchollet: {
    displayName: 'Francois Chollet',
    avatarUrl: 'https://unavatar.io/twitter/fchollet',
    profileUrl: 'https://twitter.com/fchollet',
    bio: 'Keras creator'
  }
};

const MOCK_BY_USERNAME = {
  sama: [
    createTweet(
      10001,
      'sama',
      'tweet',
      'We are seeing strong enterprise demand for multimodal AI workflows and autonomous agents.',
      2,
      { likes: 18200, retweets: 3200, replies: 1400, quotes: 420 },
      MOCK_KOL_META.sama
    ),
    createTweet(
      10002,
      'sama',
      'reply',
      'Inference costs are dropping faster than many expected.',
      6,
      { likes: 5600, retweets: 600, replies: 300, quotes: 80 },
      MOCK_KOL_META.sama
    )
  ],
  elonmusk: [
    createTweet(
      11001,
      'elonmusk',
      'tweet',
      'xAI will open source more components as model capabilities improve.',
      3,
      { likes: 32600, retweets: 5100, replies: 2900, quotes: 700 },
      MOCK_KOL_META.elonmusk
    )
  ],
  ylecun: [
    createTweet(
      12001,
      'ylecun',
      'tweet',
      'Reasoning benchmarks should be evaluated beyond narrow test suites.',
      8,
      { likes: 4200, retweets: 900, replies: 260, quotes: 70 },
      MOCK_KOL_META.ylecun
    )
  ],
  AndrewYNg: [
    createTweet(
      13001,
      'AndrewYNg',
      'tweet',
      'Vertical AI applications with clear ROI are where founders should focus.',
      5,
      { likes: 7300, retweets: 1300, replies: 380, quotes: 120 },
      MOCK_KOL_META.AndrewYNg
    )
  ],
  demishassabis: [
    createTweet(
      14001,
      'demishassabis',
      'tweet',
      'Scientific discovery with foundation models is accelerating in biology and materials.',
      10,
      { likes: 6900, retweets: 1200, replies: 210, quotes: 66 },
      MOCK_KOL_META.demishassabis
    )
  ],
  karpathy: [
    createTweet(
      15001,
      'karpathy',
      'tweet',
      'Agentic coding loops are becoming practical with stronger tool use and long context.',
      4,
      { likes: 12000, retweets: 2400, replies: 620, quotes: 200 },
      MOCK_KOL_META.karpathy
    ),
    createTweet(
      15002,
      'karpathy',
      'retweet',
      'RT @OpenAI: GPT-4.5 Turbo significantly improves coding reliability at scale.',
      1,
      { likes: 8900, retweets: 3100, replies: 410, quotes: 96 },
      MOCK_KOL_META.karpathy
    )
  ],
  GaryMarcus: [
    createTweet(
      16001,
      'GaryMarcus',
      'tweet',
      'Policy and transparency still lag behind deployment pace.',
      7,
      { likes: 2800, retweets: 500, replies: 320, quotes: 55 },
      MOCK_KOL_META.GaryMarcus
    )
  ],
  emollick: [
    createTweet(
      17001,
      'emollick',
      'tweet',
      'In education pilots, AI copilots improve iteration speed but require process redesign.',
      9,
      { likes: 3500, retweets: 700, replies: 180, quotes: 45 },
      MOCK_KOL_META.emollick
    )
  ],
  benedictevans: [
    createTweet(
      18001,
      'benedictevans',
      'tweet',
      'AI value is moving from model novelty to distribution and product integration.',
      11,
      { likes: 2600, retweets: 430, replies: 120, quotes: 38 },
      MOCK_KOL_META.benedictevans
    )
  ],
  fchollet: [
    createTweet(
      19001,
      'fchollet',
      'tweet',
      'Generalization quality matters more than leaderboard overfitting in model evaluation.',
      12,
      { likes: 3100, retweets: 580, replies: 160, quotes: 40 },
      MOCK_KOL_META.fchollet
    )
  ]
};

function getMockTweetsForKol(username, maxTweets) {
  const list = MOCK_BY_USERNAME[username] || [];
  return list.slice(0, Math.max(1, maxTweets || 20));
}

function getMockKolMeta(username) {
  const m = MOCK_KOL_META[username] || {};
  return {
    avatarUrl: m.avatarUrl || `https://unavatar.io/twitter/${username}`,
    profileUrl: m.profileUrl || `https://twitter.com/${username}`,
    bio: m.bio || ''
  };
}

module.exports = { getMockTweetsForKol, getMockKolMeta };
