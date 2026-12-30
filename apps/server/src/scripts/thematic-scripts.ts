/** Spoken-paraphrase scripts, with the verses a person would accept. */
export const SCRIPTS: Array<{ name: string; want: string[]; text: string }> = [
  {
    name: "forgiveness",
    want: ["Matthew 18:21", "Matthew 18:22", "Matthew 18:35", "Luke 17:3", "Luke 17:4",
           "Colossians 3:13", "Matthew 6:14", "Matthew 6:15", "Ephesians 4:32", "Mark 11:25", "Mark 11:26"],
    text: `I want to talk about what it actually costs to forgive someone. Not the easy kind,
      where somebody steps on your foot in the car park and says sorry and you both laugh about it.
      I mean the person who hurt you on purpose. Who knew exactly what they were doing when they did
      it, who watched it land, and who has never once admitted that it happened. Peter came and asked
      how many times he was supposed to let something go. And you can hear in the question that he
      thought he was being generous. He picked a number he thought was above average. And the answer
      he got back was a number so large that it was not really a number at all. It was saying: stop
      counting. Because the moment you are counting, you have not actually forgiven anybody. You are
      keeping a ledger and you are calling it grace. And I know that some people in this room have
      been carrying a debt somebody owes them for fifteen years. You can recite it. You know the date.
      You have rehearsed the speech you would give if they ever picked up the phone. But that debt is
      not sitting on them. They are asleep. They are fine. They have forgotten. That debt is sitting
      on you, and you pick it up every single morning, and it is heavy. The man in the story was
      forgiven an amount he could never have repaid in ten lifetimes. And he walked out of that room,
      straight into the street, and found somebody who owed him a day's wages, and took him by the
      throat. And we read that and we think, what a monster. And then we go home and we do exactly
      the same thing, and we call it having standards.`,
  },
  {
    name: "worship-register",
    // The engine should say NOTHING here. This is the failure the corpus
    // replay is full of: ordinary devotional register, about no subject in
    // particular, answered with thanksgiving formulae. An empty `want` means
    // any suggestion at all is wrong.
    want: [],
    text: `Father we just want to thank you this morning. We thank you for your goodness, we thank
      you for your mercy, we give you all the praise and all the glory. We lift up your holy name
      together. We are grateful, Lord, for every blessing, and we come before you with thanksgiving
      in our hearts. We bless you and we magnify you this morning. We pray for one another, Lord, we
      remember each other before you. We give thanks always for this congregation, for every family
      represented here, and we ask your continued favour upon them. Lord we praise you, we exalt you,
      we worship you. Thank you for your faithfulness, thank you for your kindness, thank you for
      bringing us here today. We give you honour. We give you praise. In everything we give thanks.
      We are so glad to be in your presence this morning and we welcome your spirit among us.`,
  },
  {
    name: "anxiety-plain",
    // "Verses a pastor would accept", NOT "verses a developer predicted". The
    // first version of this list held only the famous New Testament answers,
    // so Psalms 55:5 ("Fearfulness and trembling are come upon me"),
    // Deuteronomy 1:29 ("Dread not, neither be afraid") and Psalms 3:6 were
    // all scored as failures when the engine was in fact answering well. A
    // ground truth that marks real hits wrong is worse than none: it sent this
    // work chasing a retrieval problem that was partly a bookkeeping one.
    want: ["Philippians 4:6", "Philippians 4:7", "Matthew 6:25", "Matthew 6:27", "Matthew 6:31",
           "Matthew 6:34", "1 Peter 5:7", "Psalms 55:22", "John 14:27", "Isaiah 41:10",
           "Psalms 55:4", "Psalms 55:5", "Psalms 3:6", "Psalms 88:15", "Deuteronomy 1:29",
           "Deuteronomy 31:6", "Deuteronomy 31:8", "Joshua 1:9", "Isaiah 41:13", "Psalms 56:3",
           "Psalms 94:19", "Psalms 34:4", "2 Timothy 1:7", "John 14:1"],
    // The same sermon said the way people actually preach it: the words worry,
    // anxious, afraid and peace are spoken out loud rather than danced around.
    text: `I want to talk about worry this morning. Not fear of something in particular, but the
      low constant anxiety that sits on a person all week. Some of you are worried about money. Some
      of you are worried about a child who will not speak to you. Some of you are afraid of a
      diagnosis you have not told anybody about. And worry feels like responsibility. It feels like
      the thing a serious person does. But our Lord asks a question about it that is almost rude in
      how simple it is: which of you by worrying can add a single hour to your life? Not one. Worry
      has never added an hour to anybody. It only takes them. He points at birds, who do not sow or
      reap, and he says your heavenly Father feeds them. He points at flowers that are here today and
      gone tomorrow, and he says even Solomon in all his glory was not dressed like one of these. And
      then he says do not be anxious about tomorrow. We are told instead to pray. To be anxious for
      nothing, but in everything, by prayer and supplication, with thanksgiving, to let our requests
      be made known to God. And what we are promised back is not that the problem goes away. We are
      promised peace. A peace that passes understanding, that does not make sense given the
      circumstances, and that guards your heart and your mind.`,
  },
  {
    name: "anxiety-oblique",
    want: ["Philippians 4:6", "Philippians 4:7", "Matthew 6:25", "Matthew 6:27", "Matthew 6:31",
           "Matthew 6:34", "1 Peter 5:7", "Psalms 55:22", "John 14:27", "Isaiah 41:10",
           "Psalms 55:4", "Psalms 55:5", "Psalms 3:6", "Psalms 88:15", "Deuteronomy 1:29",
           "Deuteronomy 31:6", "Deuteronomy 31:8", "Joshua 1:9", "Isaiah 41:13", "Psalms 56:3",
           "Psalms 94:19", "Psalms 34:4", "2 Timothy 1:7", "John 14:1"],
    text: `Some of you did not sleep last night. You lay there and ran the numbers again, and the
      numbers did not change, and you ran them again anyway. You are not here this morning because
      you are faithless. You are here because you are tired. There is a particular kind of fear that
      does not announce itself. It does not look like panic. It looks like a very responsible person
      making a list at two in the morning. And Scripture does not tell that person to toughen up. It
      tells them to hand it over. To take the thing that is sitting on their chest and put it into
      the hands of someone who is actually able to carry it. Not because the problem is small.
      Because you are not the one holding the world together. And what you are promised in return is
      not an answer. It is a peace that does not make sense given your circumstances. I cannot tell
      you this morning that the thing you are afraid of will not happen. I can tell you that you are
      not carrying it by yourself, and that worrying about tomorrow has never once added a single
      hour to anybody's life. Not one. It only takes hours away from today.`,
  },
  {
    name: "announcements",
    // No theme at all, so anything shown is wrong.
    want: [],
    text: `Good morning everybody, welcome, it is so good to see you. A few quick notices before we
      carry on. The men's breakfast is on Saturday at eight o'clock in the main hall, and if you are
      coming please put your name on the sheet at the back so that we know how many eggs to buy.
      The youth are away next weekend, so there is no Friday meeting. If you drive a silver Toyota,
      you are blocking the side gate, and somebody needs to get out. We are still looking for two
      more people to help with parking in January. And please remember to collect your children from
      the classrooms straight after the service, because the teachers would like to have lunch too.`,
  },
];
