# Skip Logic

!!! warning "Check the skip logic after you copy a section or rename a variable"
    When you copy a section, Tangerine renames the copied variables (for example `homework` becomes
    `copy_of_homework_…`), but it does **not** change the names written inside the logic. The copied
    **Skip if**, **Show if**, **Valid if**, **Warn if**, **on-open** and **on-change** code still reads the
    original questions. The same happens when you change a variable name by hand, in a copied section or in a
    copy of a form. After either one, open every question and section that has logic, correct the names, and
    test each skip in **Preview**.

Every instrument/form, section, and individual item provides an interface for adding logic, e.g. skip logic, that controls the interactivity and presentation of the instrument, section, or item.

There are two types of skip logic that can be applied:

- On form level - used to skip an entire section and implement logic that is applicable to the entire form
- On section/page level
    - Most common case: You can implement those in the item's 'Skip If' field, or
    - Used for more complex conditions Implement the skip in the section's on-change logic

The functions that we use for skip logic are:

- getValue('name') - to check the value of input 'name'
    - Use this for Text, Number, Dates, Time, Radio buttons, or Drop down lists
- getValue('name').includes('value') - to check if 'value' is in the selected items of 'name'
    - Use this call to check if a value is in the list of selected values of a checkbox group input.
- grid specific functions - look at the end of this page for more information.

<b>Join skip logic conditions using the && (AND) and || (OR) operators 
getValue('repeatedgrade') == '1' && getValue('age') >= 1

Negate a condition using the ! (NOT) operator
getValue('repeatedgrade') != '1' Or !getValue('grades_taught').includes('1') </b>

## Logic at Question/ Input level

When we tap the Conditional Display tab, we see that here we can enter logic to hide or show a question based on previous input on that or other previous sections. 

<img src="../media/skip01.png" width="570">

In the above screenshot we see that there is a "Skip if" input a "Show if" input. The skip if condition will skip the question if the condition is true. The show if condition will show the question if the condition is true. For example:

To skip a question when the value of a previous question is not equal to 777, use the skip if condition
To show a question when the value of a previous question is equal to 777, use the show if condition
You can see how the two possible ways of skipping are opposites of one another. We can use either logic for each scenario but sometimes it is easier to think in a positive condition and other times it is easier to think in a negative condition. 

In all skip logic conditions, except for those based on grids (timed input), we use the getValue() function. To write the conditions from above in terms of skip logic we need:

The value(s) to be used in the condition
The variable name
Here is how the above condition looks in skip logic:

To skip a question when the value of question with variable homework is not equal 777
To show a question when the value of question with variable homework is equal 777


This logic can be used to compare the values of Text, Number, Email, Radio Buttons, Dropdown select input types. 

Here is the actual skip logic. 

Skip if: getValue('homework') != '777'
Show if: getValue('homework') == '777'
You can see how similar the logic is. The == sign above means "equal" and the != sign means "not equal"

You can enter only one Show-if or Skip-if condition per question. You can also use the && (AND) and || (OR) logical operators to combine conditions. We will not look into that here. 

The above use of the function applies to all input types except for Checkbox group, Timed Grid, Untimed Grid, and Location

To build logic based on the answers of a Checkbox group question, we use the getValue function but in a different way. Here we check if one of the selected options is the desired one.
To skip a question when ONE of the values of a Checkbox question with variable homework is not equal 777
To show a question when ONE of the values of a Checkbox question with variable homework is equal 777
Here is how this condition will look


Skip if: !getValue('homework').includes('777')
Show if: getValue('homework').includes('777')
Note how above we are asking if one of the selected options is 777 or if it isn't 777 - this is done with the ! (NOT) operator in front of the function. 

Take a look at how these examples look in Tangerine:

For radio button question similar to below, where we want to show up the Other Specify input only when Other is selected:

<img src="../media/skip02.png" width="570">


Use this logic in the homework_other question


<img src="../media/skip03.png" width="570">



For a checkbox group question similar to the one below

<img src="../media/skip04.png" width="570">




Use this logic to show to show a question in the stu_language_other

<img src="../media/skip05.png" width="570">



!!! Warning
    The skip logic commands used in Tangerine are case-sensitive and space-sensitive. You must type precisely the name of the variables which you want to reference.

!!! Warning
     Use single straight quotation marks to demarcate variables names ', do NOT use single slanted quotation marks ' or double quotation marks ".

## Logic at instrument/form level
At the instrument/form level, accessing this logic editor is via advanced settings in the section editor.

<img src="../media/section_editor.png" width="570">


Click on ADVANCED to see the screen below with "on-open" and "on-change" entries.

<img src="../media/advanced_editor.png" width="570">

As outlined earlier, at the item level, such logic can be added in the "Show if" field in the item editor.

<img src="../media/show_if.png" width="270">

On-open and on-change

<img src="../media/on_open.png" width="570">

As the name suggest, on-open logic is only executed when the form is opened whereas on-change logic is always executed whenever a change happens in the whole form. When selecting on-open logic either at the instrument/form level or in the section editor, the following screen appears. The interface allows JavaScript logic to be incorporated into the instrument.

## (Skip) Logic Examples

You want to skip an entire section:

Navigate to and select the "on-change" at the instrument/form level. This logic will not work if you insert it in a section (it must be defined on form level)

In this example, the section gets skipped based on responses from a previous item, e.g., if the respondent answered negatively to a previous question "Do you have children?". Note that the sectionID is provided in Tangerine in the section details as shown below. Form level skip logic is used to present or hide an entire section page to the user. This is very useful when managing a workflow and you need to display some sections but hide others according to the selected option for a question. For example, you can show a certain section only for grade 1 and hide it if grade 2 is selected.

<img src="../media/section_details.png" width="570">


    :::javascript
    if(getValue('children') == '1')
    {sectionEnable('item_1')}
    else
    {sectionDisable('item_1')}

You want to hide a set of items based on responses to an item in a previous section:

Navigate to and select the "on-open" at the section level.

In this example several items in this section are hidden based on the participant's response to the item about the child's schooling experience in a previous section.
    
    :::javascript
    if(getValue('school') == '1')
    {itemShow('grade')
    itemShow('repeatedgrade')
    itemShow('dropout')}
    else
    {itemHide('grade')
    itemHide('repeatedgrade')
    itemHide('dropout')}

You want to hide a set of items based on responses to two items in a previous section:

Navigate to and select the "on-open" at the section level.

In this example the item "teachers_name" should only be shown if the participant's previous response to "teacher_available" was yes = 1 AND if the participant' previous response to "class_selected" was "1".

    :::javascript
    if(getValue(' teacher_available') === '1' && getValue('class_selected') === '1' )
    {itemShow('teachers_name')}
    else
    {itemHide('teachers_name')}

### Show an "Other" question when Other is picked in a Location

Your location list has a place named "Other school" for schools that are not listed. When the user picks it,
ask for the school's name.

`getValue()` does not suit a Location question, because the answer holds one place per level. Use
`inputs.location.getSelectedLocation()`: it returns the place picked at the last level, with its `id` and
`label`. It returns `false` until every level is picked.

1. Add the **Location** question. Here its variable name is `location`.
2. In the same section, add a **Text** question named `other_school`. Tick **Required** and **Hidden**.
3. Open the section's settings and put one of the two versions below in **on-change logic**.

**When the ID contains "other"**, for example `school_other_12`:

    :::javascript
    var selected = inputs.location.locationListLoaded && inputs.location.getSelectedLocation()
    if (selected && selected.id.includes('other')) { itemShow('other_school') }
    else { itemHide('other_school') }

**When the label contains "Other"**, for example "Other school":

    :::javascript
    var selected = inputs.location.locationListLoaded && inputs.location.getSelectedLocation()
    if (selected && selected.label.includes('Other')) { itemShow('other_school') }
    else { itemHide('other_school') }

<img src="../media/skip-location-other.png" alt="Other school is picked and the question Name of the school shows" width="570">

If the user then picks another school, the question hides again.

!!! note
    `includes()` is case-sensitive: "Other" and "other" are different. Prefer the ID when you can, because a
    label can be translated or corrected later. Auto-generated IDs do not contain "other", so give these
    places your own ID. See [Location lists](location-lists.md#import).

### Errors in the code

The Logic interface offers syntax highlighting. This is handy when you have errors in your code. Below is an example of an error and sample message.

<img src="../media/syntax_hilite.png" width="570">


## Logic at section level
At the section level, the logic editor can be accessed by editing the Section Details clicking the pen icon on the right of the blue bar (where one can also rename the section).

<img src="../media/section_detail_editor.png" width="570">


## Skip logic with grid specific functions
You may be in the situation where you are required to perform a skip based on some results from a grid. We provide four functions that you can use in your skip logic to show or hide questions or sections based on the results of a grid.

Showing a question based on the number of attempted items on a grid

If you'd like to hide a question when the number of attempted items on a particular grid is over a certain threshold you can make use of the 'numberOfItemsAttempted(input)' function. If your grid variable is 'letter_sound' and the question you want to skip is 'Q_1' then in the question Q_1 I can insert the below skip logic(under Show If) to show it only when the number of attempted items on the grid is greater than 10

    :::javascript
    numberOfItemsAttempted(inputs.letter_sound) > 10

Showing a question based on the number of correct items of a grid

Sometimes it may be the case where you want to show a question only if there are a certain N items on the grid answered correctly. In those cases, we make use of the 'numberOfCorrectItems(input)' function. If your grid variable is 'letter_sound' and the question you want to skip is 'Q_1' then in the question Q_1 I can insert the below skip logic(under Show If) to show this question only when the number of correct items on the grid is greater than 0

    :::javascript
    numberOfCorrectItems(inputs.letter_sound) > 0

Show a question only if the grid did not auto stop

If you have set the autostop value of a grid with variable name 'letter_sound' and you want to show a question only when the grid did not discontinue due to a triggered auto stop, then you can insert the below logic into the question's Show If field:

    :::javascript
    typeof inputs.letter_sound != 'undefined' && inputs.letter_sound.gridAutoStopped

The use of the '!' gives us the opposite of the result returned by the function. If the grid stopped the result will be true. When we use the '!' in front of the function, it means that, when the grid did not stop we want a positive answer hence show the question.

Show a question based on the words per minute read on a grid

It may happen that you need to show a question only to advanced students. In those cases, we make use of the function 'itemsPerMinute(input)' This function returns the number of items per minute read by the student. We can use it, just as before, in the Show If input field of a question, like so:

    :::javascript
    itemsPerMinute(inputs.letter_sound) > 35

This call will force a question to be displayed only when the rate of reading was higher than 35 workds per minute.

!!! note 
    All of the above functions can also be used to show or a hide an entire section page.

## Skip several questions at once

**Skip a whole group.** A group (Repeatable Group) has its own **Skip if** and **Show if** on its
Conditional Display tab. When the group is skipped, every question inside it is skipped with it, and a
required question inside it no longer blocks **Next**. Use this instead of writing the same condition on
each question.

**Hide the questions in between.** In a section's **on-change**, `itemHide('name')` hides one question and
`itemShow('name')` shows it again. A hidden question does not block **Next**, even if it is required. To hide
the questions between `has_children` and `next_section_intro` when the answer is No:

    :::javascript
    if (getValue('has_children') == '0') {
      itemHide('children_count')
      itemHide('children_ages')
      itemHide('children_school')
    } else {
      itemShow('children_count')
      itemShow('children_ages')
      itemShow('children_school')
    }

Write one `itemHide` line and one `itemShow` line for each question.

!!! note
    A hidden question keeps its answer. If the user answers the questions and then changes `has_children` to No,
    those answers stay in the data. To clear them too, use **Skip if** on each question's **Conditional
    Display** tab.

`itemHide()` and `itemShow()` reach only questions in the same section. To hide a whole section, use
`sectionDisable('item_1')` at the form level (see the examples above).

| Function | What it does |
|---|---|
| `itemHide('name')` / `itemShow('name')` | Hides / shows the question; the answer is kept. |
| `itemDisable('name')` / `itemEnable('name')` | Greys out / enables the question. |

## Skip logic inside a repeatable group
A question inside a repeatable group is saved once per copy, named group.copy.question. In a group named 'person' with a question 'age', the first copy's answer is 'person.0.age', the second copy's is 'person.1.age', and so on. These functions help with logic on these questions. The editor shows them, with your group's name filled in, on the Conditional Display and Validation tabs of every question inside a group.

The examples below come from a household form: a repeatable group named 'person' with the questions 'name', 'age', 'head_phone', 'school' and 'code'.

**Show a question only in one copy**

`groupIndex()` is the position of the copy the question is in, starting from 0. To ask for a phone number only for the first household member, put this in the Show If of 'head_phone':

    :::javascript
    groupIndex() === 0

**Read another question of the same copy**

To show 'school' only for a member younger than 18, read the 'age' of the same copy. Put this in the Show If of 'school':

    :::javascript
    Number(getValue('person.' + groupIndex() + '.age')) < 18

In the screenshot below, the first member (age 34) gets the phone question and no school question.

<img src="../media/group-skip-first-copy.png" width="570">

The second member (age 12) gets the school question and no phone question.

<img src="../media/group-skip-same-copy.png" width="570">

**Count the copies**

`groupCount('person')` is how many copies the group has. To ask why the household is large once three or more members were added, put this in the Show If of a question after the group:

    :::javascript
    groupCount('person') >= 3

The question appears as soon as **Add another** creates the third member.

<img src="../media/group-skip-count.png" width="570">

**Use one question from every copy**

Read each copy's answer by its number: `getValue('person.0.age')` for the first copy, `getValue('person.1.age')` for the second, and so on. For an example that adds them up, see [Validation inside a repeatable group](validation.md#validation-inside-a-repeatable-group).

!!! note
    Forms that already read the same copy with `context.replace(...)` or `context.split('.')` keep working; the functions above are a shorter way to write the same logic.
