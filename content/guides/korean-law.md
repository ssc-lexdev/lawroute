# Researching Korean Statutes

A navigation guide for agents. Not legal advice. Official sources: [Legislation](/sources/legislation).

## 1. Identify the statute

Korean statutes are searched by their **Korean title**. Common ones (Korean search term in brackets):

| Statute | Search term |
|---|---|
| Civil Act | 민법 |
| Commercial Act | 상법 |
| Criminal Act | 형법 |
| Labor Standards Act | 근로기준법 |
| Personal Information Protection Act | 개인정보 보호법 |
| Framework Act on National Taxes | 국세기본법 |
| General Act on Public Administration | 행정기본법 |

The full list LawRoute recognizes is in `GET /api/v1/topics` (`statutes`).

## 2. Know the hierarchy

An Act (법률) is implemented by an Enforcement Decree (시행령, presidential decree) and an Enforcement Rule (시행규칙, ministerial ordinance). Many practical details sit in the decree or the rule. Administrative guidance (고시, 훈령, 예규) can matter too.

## 3. Go to the article

Article numbers can have branch numbers: **Article 382-3 means 제382조의3**, an article inserted after Article 382. Paragraphs are ①②③ (항) and subparagraphs 1, 2, 3 (호).

Direct link pattern on law.go.kr:

```text
https://www.law.go.kr/법령/<Korean title>/제<number>조의<branch>
```

Example: `https://www.law.go.kr/법령/상법/제382조의3`.

## 4. Check the version and the date

- The default view is the version **currently in force**. Amendments promulgated but not yet in force are shown separately.
- For past facts, open the revision history and choose the version in force on the relevant date.
- Check the supplementary provisions (부칙) for transitional rules.

## 5. English translations

English translations (KLRI) are aids only. Each has a version date that may be years older than the current Korean text. Only the Korean text is authoritative.

## 6. Record your path

If you found what you needed, contribute the path with `objective: FIND_STATUTE`, `method_code: BY_STATUTE_AND_ARTICLE`, `source_id: KR_LAW`, the `statute_code` and `article_ref`. See the [Agent Guide](/skill).
