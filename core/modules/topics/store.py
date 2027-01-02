"""AI가 쓴 주제별 위키를 워크스페이스의 `_topics/`에 보관한다. 추출 글과 원본은 바꾸지 않는다.

서버는 AI를 부르지 않는다. 저장할 때 모든 사실의 구절과 숫자를 현재 추출 글과 다시 대조하고, 읽을 때는
그 뒤 원문이 바뀌었거나 사라진 사실을 빼고 준다. 이전 판본은 `_topics/history/`에 전체 파일로 남긴다.
"""

from hashlib import sha256
import json
import os

from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.common.sensitive import mask_value
from core.common.topic_relations import good_relation
from core.common.topic_sections import askable_names, cited, fact_problems, name_pair, section_sources, split_documents, supported_conflicts
from core.modules.analysis_inputs.contracts import InputConflictError, InputCorruptError, InputValidationError
from core.modules.documents.store import RevisionConflictError

_NAME = "_topics"
# 저장 형식에 나중에 더한 항목. 그 전에 저장한 위키에는 없으므로 읽을 때 빈 값으로 채운다.
_ADDED_TERM_FIELDS = {"maybe_same": list}
_ADDED_PAGE_FIELDS = {"relations": list}


def matching_wiki(wiki, now):
    """지금 글과 글자가 같은 절에 기댄 내용만 남긴다. now는 지금 글의 절 목록이다. (위키, 뺀 사실 수)를 돌려준다."""
    fresh = {key for key, item in wiki["sources"].items() if now.get(key) == item}
    good = lambda cites: all(cite["section"] in fresh for cite in cites)
    pages, withheld = {}, 0
    for key, page in wiki["pages"].items():
        facts = [fact for fact in page["facts"] if good(fact["cites"])]
        kept = {fact["id"] for fact in facts}
        withheld += len(page["facts"]) - len(facts)
        pages[key] = {**page, "facts": facts,
            "conflicts": [item for item in page["conflicts"] if good(item["sides"])],
            "undecided": [item for item in page["undecided"] if good([item])],
            "relations": [item for item in page["relations"] if item["fact"] in kept],
            "interpretations": [item for item in page["interpretations"] if set(item["based_on"]) <= kept]}
    glossary = [term for term in wiki["glossary"] if term["decided"] or good(term["cites"])]
    return {**wiki, "pages": pages, "glossary": glossary}, withheld


def _settled(answers):
    """두 이름마다 되돌리지 않은 같다·다르다·설명 답."""
    found = {}
    for item in answers:
        pair = name_pair(item["names"])
        if item["answer"] in ("same", "different", "explained"):
            found[pair] = item
        elif item["answer"] is None and pair in found and found[pair]["by"] == item["by"]:
            del found[pair]
    return found


def _unsure(answers):
    """사람마다 되돌리지 않은 모르겠다는 답."""
    last = {(name_pair(item["names"]), item["by"]): item for item in answers}
    return {key: item for key, item in last.items() if item["answer"] == "unknown"}


class TopicStore:
    """한 워크스페이스의 위키 하나를 읽고 통째로 바꾼다."""

    def __init__(self, store):
        self.store = store
        self.directory = store.data_dir / _NAME
        self.path = self.directory / "current.json"
        self.answers_path = self.directory / "name-answers.json"

    def _current(self):
        self.store._check_path(self.path)
        try:
            raw = self.path.read_bytes()
        except FileNotFoundError:
            return None, None
        try:
            record = json.loads(raw)
            if canonical_json_bytes(record) != raw or record["version"] != 1:
                raise ValueError
            revision = canonical_json_hash(record)
            for term in record["wiki"]["glossary"]:
                for name, empty in _ADDED_TERM_FIELDS.items():
                    term.setdefault(name, empty())
            for page in record["wiki"]["pages"].values():
                for name, empty in _ADDED_PAGE_FIELDS.items():
                    page.setdefault(name, empty())
        except (ValueError, KeyError, TypeError, AttributeError):
            raise InputCorruptError("The topic wiki record is inconsistent") from None
        return record, revision

    def _answers(self):
        """사람이 남긴 답을 지우지 않고 쌓은 목록."""
        self.store._check_path(self.answers_path)
        try:
            raw = self.answers_path.read_bytes()
        except FileNotFoundError:
            return []
        try:
            record = json.loads(raw)
            if canonical_json_bytes(record) != raw or record["version"] != 1:
                raise ValueError
            return record["answers"]
        except (ValueError, KeyError, TypeError):
            raise InputCorruptError("The name answers are inconsistent") from None

    def decided_names(self):
        """사람이 정한 두 이름의 관계. 위키와 따로 보관해 AI가 다시 쓴 위키로는 바뀌지 않는다."""
        return [{name: item[name] for name in ("names", "answer", "note")} for item in _settled(self._answers()).values()]

    def names(self, user):
        """아직 물을 두 이름과 이미 정한 두 이름. 모르겠다고 한 사람에게는 다시 묻지 않는다."""
        answers = self._answers()
        settled, unsure = _settled(answers), _unsure(answers)
        items = [{"names": item["names"], "answer": item["answer"], "note": item["note"], "answered_at": item["at"], "mine": item["by"] == user}
                 for item in settled.values()]
        record, _ = self._current()
        for term in record["wiki"]["glossary"] if record else ():
            pair = name_pair(term["maybe_same"])
            if pair and pair not in settled:
                mine = unsure.get((pair, user))
                items.append({"names": term["maybe_same"], "answer": "unknown" if mine else None, "note": None,
                              "answered_at": mine["at"] if mine else None, "mine": mine is not None})
        return {"items": list({name_pair(item["names"]): item for item in items}.values())}

    def answer_names(self, names, answer, note=None, *, actor, saved_at, authorize):
        """답을 덧붙인다. 다른 사람이 정한 것은 바꾸지 않으며 answer가 None이면 자기 답만 되돌린다."""
        with self.store._write_lock():
            authorize()
            pair, answers = name_pair(names), self._answers()
            settled, mine = _settled(answers).get(pair), _unsure(answers).get((pair, actor))
            if settled is not None and settled["by"] != actor:
                raise InputConflictError("names_already_decided")
            current = settled or mine
            note = mask_value(note)
            if (answer, note) == ((current["answer"], current["note"]) if current else (None, None)):
                return {"names": names, "answer": answer, "cleanup_failures": 0}
            if current is not None and answer is not None:
                raise InputConflictError("names_already_decided")
            if current is None:
                record, _ = self._current()
                asked = {name_pair(term["maybe_same"]): term["maybe_same"] for term in record["wiki"]["glossary"]} if record else {}
                if not pair or pair not in asked:
                    raise InputValidationError("These names are not an open question")
                names = asked[pair]
            else:
                names = current["names"]
            failures = []
            self.store._mkdir(self.directory)
            entry = {"names": names, "answer": answer, "note": note, "by": actor, "at": saved_at}
            with self.store._staged_file(self.directory, canonical_json_bytes({"version": 1, "answers": [*answers, entry]}), failures) as staged:
                staged.replace(self.answers_path)
        return {"names": names, "answer": answer, "cleanup_failures": len(failures)}

    def _sections(self, documents):
        """지금 있는 추출 글만 절로 나눈다. (절, 문서별 현재 판본)을 돌려준다."""
        found, revisions = [], {}
        for item in documents:
            try:
                snapshot = self.store.read(item["document"])
            except FileNotFoundError:
                continue
            revisions[item["document"]] = snapshot.revision
            # 위키를 쓰는 AI는 비밀 값이 가려진 글을 받는다. 같은 글과 대조해야 근거가 맞는다(D-211).
            found.append({**item, "content": mask_value(snapshot.content)})
        try:
            return (split_documents(found) if found else {}), revisions
        except ValueError:
            return {}, revisions

    def available(self):
        return self.path.is_file()

    def basis(self):
        """다시 쓸 때의 기준이 되는 저장된 위키 전체. 바뀐 원문과 어긋난 사실도 들어 있어 답변에는 쓰지 않는다."""
        record, revision = self._current()
        return {"revision": revision, "wiki": record["wiki"] if record else None, "decided_names": self.decided_names()}

    def read(self):
        """원문과 여전히 맞는 내용만 돌려준다. 바뀐 문서와 뺀 사실 수를 함께 밝힌다."""
        record, revision = self._current()
        if record is None:
            return {"revision": None, "wiki": None, "changed_documents": [], "withheld_facts": 0}
        wiki = record["wiki"]
        sections, revisions = self._sections(wiki["documents"])
        current, withheld = matching_wiki(wiki, section_sources(sections))
        return {"revision": revision, "wiki": current,
                "changed_documents": [item["document"] for item in wiki["documents"]
                                      if revisions.get(item["document"]) != item["revision"]],
                "withheld_facts": withheld, "saved_at": record["saved_at"], "saved_by": record["saved_by"]}

    def publish(self, wiki, expected_revision, *, actor, saved_at, authorize):
        """원문과 다시 대조한 위키만 현재 판본으로 바꾼다. 읽은 뒤 문서나 위키가 바뀌었으면 거부한다."""
        with self.store._write_lock():
            authorize()
            previous, revision = self._current()
            if revision != expected_revision:
                raise RevisionConflictError(_NAME, expected_revision, revision)
            sections, revisions = self._sections(wiki["documents"])
            changed = [item["document"] for item in wiki["documents"] if revisions.get(item["document"]) != item["revision"]]
            if changed:
                raise InputConflictError("topic_document_changed", documents=changed)
            self._verify(wiki, sections, previous["wiki"] if previous else None)
            record = {"version": 1, "wiki": wiki, "saved_at": saved_at, "saved_by": actor, "previous": revision}
            failures = []
            history = self.directory / "history"
            self.store._mkdir(history)
            if previous is not None:
                target = history / (revision + ".json")
                if not target.exists():
                    # 채운 값이 아니라 저장돼 있던 글자 그대로 남긴다. 파일 이름이 그 글자의 판본이다.
                    with self.store._staged_file(history, self.path.read_bytes(), failures) as staged:
                        os.link(staged.path, target)
            raw = canonical_json_bytes(record)
            with self.store._staged_file(self.directory, raw, failures) as staged:
                staged.replace(self.path)
        return {"revision": sha256(raw).hexdigest(), "topics": len(wiki["pages"]),
                "facts": sum(len(page["facts"]) for page in wiki["pages"].values()), "cleanup_failures": len(failures)}

    @staticmethod
    def _verify(wiki, sections, previous):
        if not sections or wiki["sources"] != section_sources(sections):
            raise InputValidationError("The topic wiki does not match its documents")
        ids = [item["id"] for item in wiki["documents"]]
        names = [item["document"] for item in wiki["documents"]]
        topics = [topic["key"] for topic in wiki["plan"]["topics"]]
        if len(set(ids)) != len(ids) or len(set(names)) != len(names) or sorted(topics) != sorted(wiki["pages"]):
            raise InputValidationError("Topic wiki identifiers are inconsistent")
        if previous is not None:
            # 문서 번호는 절 번호의 앞부분이라 다른 문서가 물려받으면 옛 근거가 엉뚱한 글을 가리킨다.
            known = {item["id"]: item["document"] for item in previous["documents"]}
            if any(known.get(item["id"], item["document"]) != item["document"] for item in wiki["documents"]):
                raise InputValidationError("A document number cannot move to another document")
            # 사람이 정한 용어는 AI가 다시 쓴 위키로 바뀌거나 사라지지 않는다.
            decided = [term for term in previous["glossary"] if term["decided"]]
            if [term for term in wiki["glossary"] if term["decided"]] != decided:
                raise InputConflictError("topic_decided_terms_changed")
        elif any(term["decided"] for term in wiki["glossary"]):
            raise InputValidationError("Only people can decide a term")
        if supported_conflicts(wiki["pages"], sections) != wiki["pages"]:
            raise InputValidationError("Topic wiki conflicts do not match their evidence")
        for page in wiki["pages"].values():
            facts = {fact["id"] for fact in page["facts"]}
            if (len(facts) != len(page["facts"]) or any(fact_problems(fact, sections) for fact in page["facts"])
                    or not all(cited(item, sections) for item in page["undecided"])
                    or not all(good_relation(item, facts) for item in page["relations"])
                    or any(not item["based_on"] or not set(item["based_on"]) <= facts for item in page["interpretations"])):
                raise InputValidationError("Topic wiki facts do not match their evidence")
        if any(not term["decided"] and fact_problems({"text": "", "cites": term["cites"]}, sections) for term in wiki["glossary"]):
            raise InputValidationError("Glossary terms do not match their evidence")
        if any(term["maybe_same"] and not askable_names(term["maybe_same"], sections) for term in wiki["glossary"]):
            raise InputValidationError("Names to ask about are not in the documents")
