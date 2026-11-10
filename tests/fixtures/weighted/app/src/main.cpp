#include "fixture/weighted_sum.hpp"

#include <array>
#include <charconv>
#include <iostream>
#include <string_view>

int main(int argc, char** argv) {
    std::int64_t expected = 42;
    if (argc > 2) {
        std::cerr << "usage: github_ci_fixture [expected-integer]\n";
        return 2;
    }
    if (argc == 2) {
        const std::string_view argument(argv[1]);
        const auto parsed = std::from_chars(
            argument.data(), argument.data() + argument.size(), expected
        );
        if (parsed.ec != std::errc()
            || parsed.ptr != argument.data() + argument.size()) {
            std::cerr << "expected result must be an integer\n";
            return 2;
        }
    }
    const std::array values { 2, 5, 10 };
    const auto result = github_ci_fixture::weighted_sum(values);
    std::cout << "weighted sum: " << result << "; expected: " << expected
              << '\n';
    return result == expected ? 0 : 1;
}
