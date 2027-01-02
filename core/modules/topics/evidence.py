"""질문이 고정한 문서에 맞는 위키 목차와 페이지를 근거 번호와 함께 준다.

위키 문장 뒤의 [[s1:12:12]]는 고정된 추출 글의 줄이다. 답변은 위키가 아니라 그 줄을 인용하므로 기존 인용 검사와
원본 미리보기가 그대로 쓰인다.
"""

from collections import Counter
import math

from core.common.excerpt_match import excerpt_found
from core.common.json_codec import canonical_json_bytes
from core.common.topic_sections import SECTION_KEY, decided_line, name_pair, names_apart, section_sources, split_documents
from core.modules.knowledge.question_evidence import MAX_QUOTE_CHARACTERS, MAX_READ_LINES, _line_number, _lines, judgment_groups, resolve_evidence_ids
from .linked import Links, grams
from .store import TopicStore, matching_wiki

MAX_INDEX_BYTES = 48 * 1024
MAX_PAGES_BYTES = 80 * 1024
MAX_TOPICS = 8
MAX_JUDGMENT_BYTES = 24 * 1024
FOUND_FACTS = 20
TOPIC_ACTIONS = {"topics", "topic_pages", "topic_map", "linked_facts"}


class TopicEvidence:
    """고정 근거 안의 문서와 글자가 같은 절만 쓴다. 질문을 접수한 뒤 바뀐 위키나 문서는 섞지 않는다."""

    def __init__(self, wiki, basis, decided_names=()):
        self.basis, self.decided, self.windows = basis, decided_names, {}
        frozen = {item["document"]: (f"s{index}", item["content"]) for index, item in enumerate(basis.get("documents", []), 1)}
        self.documents = frozen
        used = [{**item, "content": frozen[item["document"]][1]} for item in wiki["documents"] if item["document"] in frozen]
        try:
            self.sections = split_documents(used) if used else {}
        except ValueError:
            self.sections = {}
        now = section_sources(self.sections)
        self.wiki, self.withheld = matching_wiki(wiki, now)
        # 절이 바뀌거나 사라진 문서뿐 아니라 새 절이 생긴 문서도 위키가 다 담지 못한 것으로 본다.
        changed = {item["document"] for one, other in ((wiki["sources"], now), (now, wiki["sources"]))
                   for key, item in one.items() if other.get(key) != item}
        written = {item["document"] for item in wiki["documents"]}
        self.missing = sorted(name for name in frozen if name not in written or name in changed)
        # 질문 하나에 고정하는 문서 수에는 한도가 있어, 위키에는 있지만 이 질문이 쓸 수 없는 문서를 밝힌다.
        self.outside = sorted(written - set(frozen))
        self.titles = {topic["key"]: topic["title"] for topic in wiki["plan"]["topics"]}

    def _window(self, key):
        """절의 줄 범위. 온톨로지를 이을 때 모든 문장의 근거를 찾으므로 절마다 한 번만 센다."""
        if key not in self.windows:
            section = self.sections[key]
            prefix, content = self.documents[section["document"]]
            lines, (start, end) = _lines(content), section["range"]
            self.windows[key] = (prefix, lines, _line_number(content, start), min(len(lines), _line_number(content, max(start, end - 1))))
        return self.windows[key]

    def _identifier(self, cite):
        """구절이 있는 줄의 근거 번호. 한 줄에서 찾지 못하면 절 전체를 쓴다."""
        prefix, lines, first, last = self._window(cite["section"])
        for size in (1, 2, 3):
            for line in range(first, last - size + 2):
                if excerpt_found(cite["quote"], "".join(lines[line - 1:line - 1 + size])):
                    return self._bounded(prefix, lines, line, line + size - 1)
        return self._bounded(prefix, lines, first, last)

    @staticmethod
    def _bounded(prefix, lines, first, last):
        if last - first + 1 > MAX_READ_LINES or len("".join(lines[first - 1:last])) > MAX_QUOTE_CHARACTERS:
            return None
        return f"{prefix}:{first}:{last}"

    def _place(self, text):
        name = lambda key: f"{self.sections[key]['name']} {self.sections[key]['label']}"
        return SECTION_KEY.sub(lambda match: name(match[0]) if match[0] in self.sections else match[0], text)

    def _line(self, text, cites, served):
        """문장과 근거 번호. 번호를 붙일 수 없는 근거뿐이면 그 문장을 주지 않는다."""
        found = [identifier for cite in cites if (identifier := self._identifier(cite))]
        if not found:
            return None
        served.update(dict.fromkeys(found))
        return self._place(text) + " " + "".join(f"[[{identifier}]]" for identifier in dict.fromkeys(found))

    def _found(self, question):
        """질문과 낱말이 겹치는 사실. 목차만으로는 드러나지 않는 페이지를 알려 준다."""
        facts = [(key, fact) for key, page in self.wiki["pages"].items() for fact in page["facts"]]
        counts = [Counter(grams(f"{self.titles[key]} {fact['heading']} {fact['text']}")) for key, fact in facts]
        if not facts:
            return []
        spread, average = Counter(gram for count in counts for gram in count), sum(sum(count.values()) for count in counts) / len(counts)
        wanted, scored = set(grams(question)), []
        for index, count in enumerate(counts):
            length = 1.2 * (0.25 + 0.75 * sum(count.values()) / average)
            score = sum(math.log(1 + len(facts) / spread[gram]) * count[gram] * 2.2 / (count[gram] + length) for gram in wanted if gram in count)
            if score:
                scored.append((-score, index))
        return [facts[index] for _, index in sorted(scored)[:FOUND_FACTS]]

    def index(self, question):
        """목차. 크기를 넘으면 질문과 가까운 주제부터 담고 뺀 수를 밝힌다."""
        found = self._found(question)
        near = Counter(key for key, _ in found)
        topics = [topic for topic in self.wiki["plan"]["topics"] if self.wiki["pages"][topic["key"]]["facts"]]
        lines, size = {}, 0
        for topic in sorted(topics, key=lambda topic: -near[topic["key"]]):
            page = self.wiki["pages"][topic["key"]]
            line = " | ".join((f"{topic['key']}: {topic['title']}", topic["scope"], ", ".join(page["aliases"][:12]),
                               ", ".join(dict.fromkeys(fact["heading"] for fact in page["facts"]))))
            size += len(line.encode("utf-8")) + 1
            if size > MAX_INDEX_BYTES:
                break
            lines[topic["key"]] = line
        return {"kind": "topic_wiki", "action": "topics", "index": [lines[topic["key"]] for topic in topics if topic["key"] in lines],
                "found_by_words": [f"{key}: {self._place(fact['text'])}" for key, fact in found],
                "omitted_topics": len(topics) - len(lines), "documents_not_in_wiki": self.missing,
                "documents_outside_question": self.outside,
                "evidence_ids": [], "citations": []}

    def _links(self):
        """근거 번호를 붙일 수 있는 문장과 온톨로지를 잇는다."""
        facts = [(key, fact, list(dict.fromkeys(found))) for key, page in self.wiki["pages"].items() for fact in page["facts"]
                 if (found := [identifier for cite in fact["cites"] if (identifier := self._identifier(cite))])]
        return Links(facts, self.wiki["pages"], self.wiki["glossary"], self.basis)

    def map(self):
        """주제와 그 글에 나오는 온톨로지 대상. 문장은 싣지 않는다."""
        topics = [topic for topic in self.wiki["plan"]["topics"] if self.wiki["pages"][topic["key"]]["facts"]]
        return {"kind": "topic_wiki", "action": "topic_map", "map": self._links().map(topics) if topics else [],
                "documents_not_in_wiki": self.missing, "documents_outside_question": self.outside, "evidence_ids": [], "citations": []}

    def linked(self, topics, entities, words, question):
        """온톨로지로 이어진 문장만 주제별로 묶어 준다. 어긋남과 미정은 고른 주제의 것을 함께 준다."""
        links = self._links()
        chosen, named = links.choose(question, set(topics), entities, words)
        wanted = {}
        for index in chosen:
            wanted.setdefault(links.facts[index][0], set()).add(links.facts[index][1]["id"])
        served, pages = {}, []
        for topic in self.wiki["plan"]["topics"]:
            if topic["key"] in wanted or topic["key"] in topics:
                page = self._page(topic, served, wanted.get(topic["key"], set()), notes=topic["key"] in topics)
                if "\n" in page["text"]:
                    pages.append(page)
        return {**self._with_context(pages, question, served, action="linked_facts"), "relations": links.lines(chosen, named)}

    def _page(self, topic, served, only=None, notes=True):
        page, lines = self.wiki["pages"][topic["key"]], [topic["scope"]]
        groups = {}
        for fact in page["facts"]:
            if (only is None or fact["id"] in only) and (line := self._line(fact["text"], fact["cites"], served)):
                groups.setdefault(fact["heading"], []).append("- " + line)
        for heading, facts in groups.items():
            lines += [f"## {heading}", *facts]
        if not notes:
            return {"topic": topic["key"], "title": topic["title"], "text": "\n".join(lines)}
        conflicts = []
        for item in page["conflicts"]:
            sides = [line for side in item["sides"] if (line := self._line(side["text"], [side], served))]
            if len(sides) > 1:
                conflicts += [f"- {self._place(item['question'])}", *(f"  - {side}" for side in sides)]
        undecided = ["- " + line for item in page["undecided"] if (line := self._line(item["text"], [item], served))]
        facts = {fact["id"]: fact for fact in page["facts"]}
        inferred = ["- " + line for item in page["interpretations"] if (line := self._line(
            item["text"], [cite for key in item["based_on"] for cite in facts[key]["cites"]], served))]
        for title, items in (("문서 안에서 어긋나는 것", conflicts), ("아직 정해지지 않은 것", undecided),
                             ("AI의 해석 (원문에 직접 적힌 말이 아님)", inferred)):
            if items:
                lines += [f"## {title}", *items]
        return {"topic": topic["key"], "title": topic["title"], "text": "\n".join(lines)}

    def _judgments(self, text, served):
        """위키는 사람의 판단을 모르고 쓴 글이라, 질문과 고른 페이지에 가까운 판단부터 함께 준다. (항목, 뺀 묶음 수)"""
        wanted, scored = set(grams(text)), []
        for key, items in judgment_groups(self.basis).items():
            held = set(grams(" ".join(entity.get("label", "") for item in items for entity in item.get("entities", []))))
            scored.append((-len(held & wanted) / max(1, len(held)), len(scored), key, items))
        given, omitted, size = [], 0, 0
        for _, _, key, items in sorted(scored):
            size += len(canonical_json_bytes(items))
            if size > MAX_JUDGMENT_BYTES:
                omitted += 1
                continue
            try:
                resolve_evidence_ids(self.basis, [key])
            except ValueError:
                pass
            else:
                served[key] = None
                items = [{**item, "evidence_id": key} for item in items]
            given += items
        return given, omitted

    def _names(self, question, text):
        """질문이나 고른 페이지와 닿는 두 이름. (사람이 정한 말, 아직 모르는 짝)이다."""
        near = lambda names: any(word in question.casefold() for word in name_pair(names)) or names_apart(names, text)
        settled = {name_pair(item["names"]) for item in self.decided}
        decided = [decided_line(item) for item in self.decided if near(item["names"])]
        unsure = {name_pair(names): names for term in self.wiki["glossary"]
                  if (names := term["maybe_same"]) and name_pair(names) not in settled and near(names)}
        return decided, list(unsure.values())

    def pages(self, keys, question):
        """고른 페이지를 통째로 준다. 크기를 넘는 페이지는 자르지 않고 이름만 알린다."""
        topics = {topic["key"]: topic for topic in self.wiki["plan"]["topics"]}
        chosen, omitted, served, size = [], [], {}, 0
        for key in list(dict.fromkeys(keys))[:MAX_TOPICS]:
            if key not in topics:
                continue
            added = {}
            page = self._page(topics[key], added)
            length = len(canonical_json_bytes(page))
            if chosen and size + length > MAX_PAGES_BYTES:
                omitted.append({"topic": key, "title": topics[key]["title"]})
                continue
            size += length
            chosen.append(page)
            served.update(added)
        taken = {page["topic"] for page in chosen}
        others = [line for key, fact in self._found(question) if key not in taken and (line := self._line(fact["text"], fact["cites"], served))]
        return {**self._with_context(chosen, question, served, action="topic_pages"), "facts_on_other_pages": others, "omitted_pages": omitted}

    def _with_context(self, chosen, question, served, *, action):
        """고른 글과 닿는 용어·사람이 정한 이름·사람의 판단과 실제로 준 근거의 인용."""
        text = " ".join([question, *(page["text"] for page in chosen)]).casefold()
        terms = [f"{term['name']}" + (f" (= {', '.join(term['others'])})" if term["others"] else "") + f": {self._place(term['meaning'])}"
                 for term in self.wiki["glossary"] if any(word.casefold() in question.casefold() for word in [term["name"], *term["others"]])
                 or term["decided"] and term["name"].casefold() in text]
        decided_names, unsure_names = self._names(question, text)
        judgments, judgments_omitted = self._judgments(text, served)
        identifiers = list(served)
        citations = [citation for start in range(0, len(identifiers), 100)
                     for citation in resolve_evidence_ids(self.basis, identifiers[start:start + 100])]
        return {"kind": "topic_wiki", "action": action, "pages": chosen, "terms": terms,
                "decided_names": decided_names, "unsure_names": unsure_names,
                "judgments": judgments, "omitted_judgments": judgments_omitted,
                "documents_not_in_wiki": self.missing,
                "documents_outside_question": self.outside, "evidence_ids": identifiers,
                "citations": [{"evidence_id": key, "citation": value} for key, value in zip(identifiers, citations)]}


def topic_evidence(store, basis, query, question):
    """위키가 없으면 빈 목차를 준다. 그때 클라이언트는 기존 방식으로 답한다."""
    saved = TopicStore(store).basis()
    wiki = saved["wiki"]
    if wiki is None:
        return {"kind": "topic_wiki", "action": query["action"], "index": [], "map": [], "evidence_ids": [], "citations": []}
    evidence = TopicEvidence(wiki, basis, saved["decided_names"])
    topics = query.get("topics") or []
    if query["action"] == "topic_map":
        return evidence.map()
    if query["action"] == "linked_facts":
        return evidence.linked(topics, query.get("entities") or [], query.get("words") or [], question)
    return evidence.index(question) if query["action"] == "topics" else evidence.pages(topics, question)
