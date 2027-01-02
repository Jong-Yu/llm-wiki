"""온톨로지의 대상에서 위키 문장으로 가는 길을 만든다.

관계는 두 곳에서 온다. 위키 문장에서 바로 뽑은 관계와, 문서에서 뽑아 사람이 검토하는 관계다. 뒤의 것은 근거가 된
원문 줄이 같은 위키 문장에 잇는다. 어느 쪽이든 문장을 거쳐 원문 줄까지 간다.
"""

from collections import Counter, defaultdict
import math
import re

from core.common.topic_relations import entity_key
from core.modules.knowledge.question_evidence import judged_relations

MAX_FACT_BYTES = 40 * 1024
MAX_MAP_BYTES = 64 * 1024
MAX_RELATIONS = 70
# 지도에는 물을 때 부를 만한 짧은 이름만 싣는다. 긴 이름도 찾기에는 쓴다.
MAP_NAME_CHARACTERS = 14
SEEDS = 12


def grams(text):
    return [word[index:index + 2] for word in re.sub(r"[^0-9a-z가-힣]+", " ", text.casefold()).split()
            for index in range(max(1, len(word) - 1))]


class Links:
    """facts는 [(주제, 사실, 근거 번호들)]이고 번호는 그 목록의 자리다."""

    def __init__(self, facts, pages, glossary, basis):
        self.facts, self.labels = facts, {}
        self.by_entity, self.by_fact, self.relations = defaultdict(set), defaultdict(set), []
        self.same = {entity_key(other): entity_key(term["name"]) for term in glossary for other in term["others"]}
        places = {(key, fact["id"]): index for index, (key, fact, _) in enumerate(facts)}
        for key, page in pages.items():
            for item in page["relations"]:
                if (key, item["fact"]) in places:
                    self._add(item["subject"], item["predicate"], item["object"], item["condition"], {places[key, item["fact"]]})
        lines = defaultdict(set)
        for index, (_, _, identifiers) in enumerate(facts):
            for identifier in identifiers:
                material, first, last = identifier.split(":")
                for line in range(int(first), int(last) + 1):
                    lines[material, line].add(index)
        for item in judged_relations(basis):
            found = set().union(*(lines.get((item["material"], line), ()) for line in range(item["start_line"], item["end_line"] + 1)))
            if found:
                self._add(item["subject"], item["predicate"], item["object"], item["condition"], found)

    def _key(self, name):
        key = entity_key(name)
        key = self.same.get(key, key)
        self.labels.setdefault(key, name)
        return key

    def _add(self, subject, predicate, target, condition, facts):
        keys = [self._key(name) for name in (subject, target) if name and entity_key(name)]
        for key in keys:
            self.by_entity[key] |= facts
            for fact in facts:
                self.by_fact[fact].add(key)
        if len(keys) == 2:
            self.relations.append((keys[0], predicate, keys[1], condition or "", facts))

    def map(self, topics):
        """주제마다 그 글에 나오는 대상. 많이 나온 이름부터 싣는다."""
        names = defaultdict(Counter)
        for index, (key, _, _) in enumerate(self.facts):
            names[key].update(name for name in self.by_fact[index] if len(name) <= MAP_NAME_CHARACTERS)
        room = max(1, (MAX_MAP_BYTES - sum(len(f"{topic['key']}: {topic['title']} | \n".encode()) for topic in topics)) // max(1, len(topics)))
        lines, spare = [], 0
        for topic in sorted(topics, key=lambda topic: sum(len(self.labels[name].encode()) + 2 for name in names[topic["key"]])):
            taken, size = [], 0
            for name, _ in sorted(names[topic["key"]].items(), key=lambda item: (-item[1], self.labels[item[0]])):
                length = len(self.labels[name].encode()) + 2
                if size + length > room + spare:
                    break
                size += length
                taken.append(self.labels[name])
            # 이름이 적은 주제가 남긴 자리는 뒤의 큰 주제가 쓴다.
            spare += room - size
            lines.append(f"{topic['key']}: {topic['title']} | {', '.join(taken)}")
        order = {topic["key"]: index for index, topic in enumerate(topics)}
        return sorted(lines, key=lambda line: order[line.split(":", 1)[0]])

    def _spread(self, entities):
        """대상마다 이어진 문장에 점수를 나눈다. 여러 문장에 나오는 흔한 대상은 문장마다 적게 준다."""
        scores = Counter()
        for key, weight in entities.items():
            for fact in self.by_entity.get(key, ()):
                scores[fact] += weight / math.sqrt(len(self.by_entity[key]))
        top = max(scores.values(), default=1)
        return {fact: value / top for fact, value in scores.items()}

    def choose(self, question, topics, entities, words):
        """(고른 문장 번호, 질문이 가리키는 대상). 낱말·대상·주제로 고르고, 고른 문장과 같은 대상의 문장까지 한 번 더 간다."""
        counts = [set(grams(f"{fact['heading']} {fact['text']}")) for _, fact, _ in self.facts]
        spread = Counter(gram for count in counts for gram in count)
        weight = lambda gram: math.log(1 + len(counts) / (1 + spread[gram]))
        wanted = set(grams(" ".join([question, *words])))
        near = [sum(weight(gram) ** 2 for gram in count & wanted) / math.sqrt(sum(weight(gram) ** 2 for gram in count) or 1) for count in counts]
        top = max(near, default=0) or 1
        asked = entity_key(question)
        named = {self.same.get(entity_key(name), entity_key(name)) for name in entities} & self.by_entity.keys()
        named |= {self.same.get(key, key) for key in [*self.by_entity, *self.same] if len(key) > 2 and key in asked} & self.by_entity.keys()
        linked = self._spread(dict.fromkeys(named, 1))
        scores = {index: value / top + 0.7 * linked.get(index, 0) + (0.3 if self.facts[index][0] in topics else 0) for index, value in enumerate(near)}
        seeds = Counter()
        for index in sorted(scores, key=scores.get, reverse=True)[:SEEDS]:
            for key in self.by_fact[index]:
                seeds[key] += scores[index] / len(self.by_fact[index])
        for index, value in self._spread(seeds).items():
            scores[index] += 0.4 * value
        chosen, size = set(), 0
        for index in sorted(scores, key=scores.get, reverse=True):
            size += len(self.facts[index][1]["text"].encode())
            if size > MAX_FACT_BYTES:
                break
            chosen.add(index)
        return chosen, named

    def lines(self, chosen, named):
        """고른 문장을 잇는 관계 가운데 질문이 가리키는 대상의 것."""
        found = {}
        for subject, predicate, target, condition, facts in self.relations:
            shown = sorted(facts & chosen)
            if shown and {subject, target} & named:
                text = f"{self.labels[subject]} -{predicate}-> {self.labels[target]}" + (f" ({condition})" if condition else "")
                found.setdefault(text, "".join(f"[[{identifier}]]" for identifier in self.facts[shown[0]][2][:1]))
        return [f"{text} {marker}" for text, marker in list(found.items())[:MAX_RELATIONS]]
