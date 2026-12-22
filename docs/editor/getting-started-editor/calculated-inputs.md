<style>
code {
  white-space : pre-wrap !important;
  word-break: break-word;
}
</style>
# Calculated inputs

A calculated input holds a value that the form works out by itself, such as a total. The user does not see
it. It is saved with the answers and has its own column in the CSV.

You need two things: a hidden question to hold the result, and one line of code that fills it.

## Steps

The example adds up three number questions named `boys`, `girls` and `teachers`, and saves the result in
`total_people`.

1. **Add the hidden question.** In the same section as the three questions, add a **Text** question. Give it
   the variable name `total_people` and turn on **Hidden**.
2. **Open the section's settings.** Click the pen icon on the right of the section header.
3. **Add the code.** Open **on-change logic** and type:

    ```
    inputs.total_people.value = (parseInt(getValue('boys')) || 0) + (parseInt(getValue('girls')) || 0) + (parseInt(getValue('teachers')) || 0)
    ```

4. Click **Submit**, then **Save** the form.
5. **Test it.** Turn **Hidden** off for now, open **Preview**, change the three answers and check the total.
   Then turn **Hidden** on again.

<img src="../media/calc-on-change.png" alt="The section settings with the formula in on-change logic" width="570">

The code runs each time an answer in the section changes, so the total is always up to date.

How to read the formula:

- `inputs.total_people.value =` puts the result in the hidden question. Use your own variable name.
- `getValue('boys')` reads an answer. Answers are text.
- `parseInt( … )` turns the text into a whole number. Without it, 2 and 3 give "23" instead of 5.
- `|| 0` counts a blank answer as 0. Without it, one blank answer makes the whole result `NaN`
  ("not a number").

!!! note "Where to put the hidden question"
    Put it in the same section as the questions it adds up, or in a later section. The code always goes in the
    **on-change logic** of the section that holds the **hidden question**. It can read answers from earlier
    sections, but it can fill only a question in its own section.

!!! warning
    If you rename a question, or copy the section, correct the names in the formula too. See
    [Skip logic](skip-logic.md).

## Examples

### Add up numbers, radio buttons or dropdowns

Turn each answer into a number with `parseInt()` and join them with `+`. For radio buttons and dropdowns, each
option's **value** must be a number, for example 0, 1 and 2.

```
inputs.total_score.value = (parseInt(getValue('question1')) || 0) + (parseInt(getValue('question2')) || 0)
```

### Count the ticked options of a checkbox group

For a checkbox group, `getValue()` gives the list of ticked options, and `.length` is how many there are:

```
inputs.total_materials.value = getValue('materials').length
```

For two checkbox groups, use `+`:

```
inputs.total_items.value = getValue('materials').length + getValue('books').length
```

### Add up points in a checkbox group

Use this when the options are worth different points. Write one line for each option:

```
var total = 0
if (getValue('materials').includes('1')) total = total + 1
if (getValue('materials').includes('2')) total = total + 2
if (getValue('materials').includes('5')) total = total + 5
inputs.total_materials.value = total
```

Read each line as "if option 1 is ticked, add 1". The value in quotes is the option's **value**; the number at
the end is its points.

!!! warning
    Do not use `parseInt()` on a checkbox group. It reads only the first ticked option.

## See also

- [Skip logic](skip-logic.md)
- [Validation](validation.md)
- [Downloading your data](downloading-your-data.md)
